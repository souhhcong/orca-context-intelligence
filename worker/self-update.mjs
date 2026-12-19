// @ts-check
// Update check and one-click update for this plugin, inside Orca.
//
// Plugins have no host API to update themselves, so Update runs Orca's own
// command, `orca plugin update <key>`, for this plugin only. Orca does the
// install and its checks: an update that asks for more access stops with
// approval_required, and the panel shows the command to approve it by hand.
//
// Which release is newest:
//   - installed from Orca's catalog: the catalog copy Orca keeps on disk
//     (plugins-data/marketplaces/snapshots), no network;
//   - installed from GitHub: the repository's newest vX.Y.Z tag, asked of
//     GitHub at most every 6 hours while "Check for updates" is on.
// A development folder (`orca plugin dev load`) has no install to update.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { orcaUserDataDir } from './orca-focus.mjs';

export const REPO = 'souhhcong/orca-context-intelligence';
export const TAGS_API = `https://api.github.com/repos/${REPO}/tags?per_page=100`;
export const CHECK_TTL_MS = 6 * 3_600_000;
const ERROR_BACKOFF_MS = 15 * 60_000;
const FORCE_MIN_MS = 30_000;
const UPDATE_TIMEOUT_MS = 180_000;

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** `<publisher>.<id>`, as Orca names installs. */
const PLUGIN_KEY_RE = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/;

/**
 * `[major, minor, patch, prerelease]` from `v1.2.3` / `1.2.3-rc.1`, or null.
 * @param {unknown} v
 * @returns {[number, number, number, string] | null}
 */
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] || ''] : null;
}

/**
 * <0, 0 or >0 like a sort comparator, SemVer precedence for prereleases.
 * @param {unknown} a
 * @param {unknown} b
 */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (const i of /** @type {const} */ ([0, 1, 2])) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  if (pa[3] === pb[3]) return 0;
  if (!pa[3]) return 1;
  if (!pb[3]) return -1;
  return pa[3].localeCompare(pb[3], 'en', { numeric: true });
}

/** @param {unknown[]} versions */
function newest(versions) {
  return versions.map((v) => String(v).replace(/^v/, '')).filter((v) => parseVersion(v)).sort(compareVersions).at(-1) || null;
}

/** @param {string} path */
function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The `version` in this plugin's orca-plugin.json. */
export function installedVersion(root = PLUGIN_ROOT) {
  try {
    return String(JSON.parse(readFileSync(join(root, 'orca-plugin.json'), 'utf8')).version || '');
  } catch {
    return '';
  }
}

/**
 * This install's key (`souhhcong.context-intelligence`): Orca runs installed
 * plugins from `<userData>/plugins/<key>/…`. Empty for a development folder.
 * @param {{ root?: string, userDataDir?: string }} [options]
 */
export function pluginKey({ root = PLUGIN_ROOT, userDataDir = orcaUserDataDir() } = {}) {
  const rel = relative(real(join(userDataDir, 'plugins')), real(root));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return '';
  const key = rel.split(sep)[0];
  return PLUGIN_KEY_RE.test(key) ? key : '';
}

/**
 * Where this install came from, from Orca's plugins.lock.json:
 * `{ kind: 'catalog' | 'git' | 'local-path' | ..., url, path }`, or null.
 * @param {string} key
 * @param {string} userDataDir
 */
export function installSource(key, userDataDir) {
  try {
    const lock = JSON.parse(readFileSync(join(userDataDir, 'plugins', 'plugins.lock.json'), 'utf8'));
    const source = lock?.plugins?.[key]?.source;
    return source && typeof source === 'object'
      ? { kind: String(source.kind || ''), url: String(source.url || ''), path: String(source.path || '') }
      : null;
  } catch {
    return null;
  }
}

/**
 * The newest release of `key` in the catalogs Orca has on disk, or null.
 * @param {string} key
 * @param {string} userDataDir
 */
export function catalogLatest(key, userDataDir) {
  const dir = join(userDataDir, 'plugins-data', 'marketplaces', 'snapshots');
  const versions = [];
  let files = [];
  try {
    files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    return null;
  }
  for (const name of files) {
    try {
      const snapshot = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const plugins = Array.isArray(snapshot?.marketplace?.plugins) ? snapshot.marketplace.plugins : [];
      for (const plugin of plugins) {
        if (plugin?.id !== key || !Array.isArray(plugin.releases)) continue;
        for (const release of plugin.releases) versions.push(release?.version);
      }
    } catch {
      // A snapshot Orca is rewriting, or another layout: skip it.
    }
  }
  return newest(versions);
}

/**
 * Orca's command-line tool, found from the app the worker runs in (workers
 * get no CLI path in their environment), or ''.
 * @param {{ execPath?: string, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, exists?: (path: string) => boolean }} [options]
 */
export function findOrcaCli({ execPath = process.execPath, platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const path = platform === 'win32' ? win32 : posix;
  const name = platform === 'win32' ? 'orca.cmd' : 'orca';
  const candidates = [];
  if (env.ORCA_CLI_BIN_DIR) candidates.push(path.join(env.ORCA_CLI_BIN_DIR, name));
  if (platform === 'darwin') {
    // …/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper
    const app = /^(.*?\.app)\/Contents\//.exec(execPath)?.[1];
    if (app) candidates.push(path.join(app, 'Contents', 'Resources', 'bin', name));
  } else {
    candidates.push(path.join(path.dirname(execPath), 'resources', 'bin', name));
  }
  return candidates.find((candidate) => exists(candidate)) || '';
}

/**
 * One line for a failed release check.
 * @param {any} err
 */
export function checkErrorText(err) {
  const msg = String(err?.message || err || '');
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'GitHub didn’t answer in time. Will retry later.';
  if (err?.status === 403 || err?.status === 429) return 'GitHub rate limit reached. Will retry later.';
  if (err?.status >= 500) return `GitHub is having trouble (${err.status}). Will retry later.`;
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network/i.test(msg)) return 'Couldn’t reach GitHub. Check your connection.';
  return `Couldn’t check for updates: ${msg}`;
}

const state = {
  /** @type {string | null} */ latest: null,
  checkedAtMs: 0,
  lastAttemptMs: 0,
  error: '',
  /** @type {Promise<void> | null} */ inFlight: null
};
/** @type {Promise<UpdateResult> | null} */
let updateInFlight = null;
/** @type {string | null} */
let updateTarget = null;
/** How the last Update in this worker ended; a restarted worker has none. */
/** @type {{ ok: boolean, error?: string } | null} */
let lastUpdate = null;

/** Test seam. */
export function resetUpdateState() {
  Object.assign(state, { latest: null, checkedAtMs: 0, lastAttemptMs: 0, error: '', inFlight: null });
  updateInFlight = null;
  updateTarget = null;
  lastUpdate = null;
}

/**
 * @typedef {{ root?: string, userDataDir?: string, execPath?: string, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv, exists?: (path: string) => boolean }} Where
 */

/** @param {Where} where */
function locate(where) {
  const userDataDir = where.userDataDir || orcaUserDataDir();
  const key = pluginKey({ root: where.root || PLUGIN_ROOT, userDataDir });
  return { userDataDir, key, source: key ? installSource(key, userDataDir) : null };
}

/**
 * @param {Where} where
 * @param {{ key: string, source: { kind: string, url: string } | null }} found
 */
function statusFrom(where, { key, source }) {
  const current = installedVersion(where.root || PLUGIN_ROOT);
  const cli = key ? findOrcaCli(where) : '';
  const reason = !key
    ? 'This is a development copy (orca plugin dev load): it reloads when its files change.'
    : !cli
      ? `Couldn’t find Orca’s orca command. Run orca plugin update ${key} in a terminal.`
      : null;
  const updateAvailable = Boolean(state.latest && current && compareVersions(state.latest, current) > 0);
  return {
    current,
    latest: state.latest,
    checkedAtMs: state.checkedAtMs || null,
    error: state.error || null,
    updateAvailable,
    pluginKey: key || null,
    source: source?.kind || (key ? 'unknown' : 'development'),
    canUpdate: !reason,
    reason,
    updating: Boolean(updateInFlight),
    lastUpdate
  };
}

/** @param {{ kind: string, url: string } | null} source */
function fromGitHub(source) {
  return source?.kind === 'git' || /github\.com[/:]souhhcong\/orca-context-intelligence/i.test(source?.url || '');
}

/**
 * Current against the newest release. A folder install reads its folder's
 * manifest; a catalog install reads Orca's catalog copy; a GitHub install asks GitHub at most once per CHECK_TTL_MS
 * (FORCE_MIN_MS when forced), backing off after errors. `local` only reads
 * what is installed: the panel polls it while the worker restarts.
 * @param {Where & { force?: boolean, local?: boolean, nowMs?: number, fetchImpl?: typeof fetch }} [options]
 */
export async function checkForUpdate({ force = false, local = false, nowMs = Date.now(), fetchImpl = globalThis.fetch, ...where } = {}) {
  const found = locate(where);
  if (local || !found.key) return statusFrom(where, found);

  // A folder install updates by copying its folder again, so the folder's
  // manifest is its newest release.
  if (found.source?.kind === 'local-path') {
    state.latest = (found.source.path && installedVersion(found.source.path)) || null;
    state.checkedAtMs = nowMs;
    state.error = '';
    return statusFrom(where, found);
  }

  if (!fromGitHub(found.source)) {
    state.latest = catalogLatest(found.key, found.userDataDir);
    state.checkedAtMs = nowMs;
    state.error = '';
    return statusFrom(where, found);
  }

  const fresh = state.checkedAtMs && nowMs - state.checkedAtMs < (force ? FORCE_MIN_MS : CHECK_TTL_MS);
  const backingOff = Boolean(state.error) && nowMs - state.lastAttemptMs < (force ? FORCE_MIN_MS : ERROR_BACKOFF_MS);
  if (!state.inFlight && !fresh && !backingOff && typeof fetchImpl === 'function') {
    state.lastAttemptMs = nowMs;
    state.inFlight = (async () => {
      try {
        const res = await fetchImpl(TAGS_API, {
          // no-cache: a cached list from before a tag landed would otherwise
          // hide that release for the whole CHECK_TTL_MS.
          headers: { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache', 'User-Agent': 'orca-context-intelligence-update-check' },
          signal: AbortSignal.timeout(10_000)
        });
        if (!res.ok) throw Object.assign(new Error(`GitHub returned ${res.status}`), { status: res.status });
        const tags = await res.json();
        const latest = newest(Array.isArray(tags) ? tags.map((tag) => tag?.name) : []);
        if (!latest) throw new Error('The repository has no version tag');
        state.latest = latest;
        state.checkedAtMs = nowMs;
        state.error = '';
      } catch (err) {
        state.error = checkErrorText(err);
      } finally {
        state.inFlight = null;
      }
    })();
  }
  if (state.inFlight) await state.inFlight;
  return statusFrom(where, found);
}

/**
 * @typedef {{ ok: boolean, current?: string, error?: string, approveCommand?: string } & Record<string, unknown>} UpdateResult
 */

/**
 * The reply of `orca plugin update --json`, as an UpdateResult.
 * @param {string} stdout
 * @param {string} key
 * @param {string} expected
 * @returns {UpdateResult}
 */
export function readUpdateReply(stdout, key, expected) {
  let reply = null;
  try {
    reply = JSON.parse(stdout);
  } catch {
    reply = null;
  }
  if (reply?.ok === true) return { ok: true, current: expected };
  const error = reply?.error;
  const steps = Array.isArray(error?.data?.nextSteps) ? error.data.nextSteps.map(String) : [];
  if (error?.code === 'approval_required') {
    // Orca echoes our own --json; the command is for a person to paste.
    const found = steps.map((step) => /orca plugin (?:update|install)[^`]*--approve\s+[^\s`"']+/.exec(step)?.[0]).find(Boolean) || '';
    const approveCommand = found.replace(/\s+--json\b/g, '');
    return {
      ok: false,
      approveCommand,
      error: approveCommand
        ? `This update asks for more access, so Orca wants your approval. Review it, then run: ${approveCommand}`
        : `This update asks for more access, so Orca wants your approval. Run orca plugin update ${key} in a terminal to review it.`
    };
  }
  const message = String(error?.message || '').trim();
  return { ok: false, error: message ? `Update failed: ${message}` : 'Update failed: Orca gave no reason.' };
}

/**
 * Runs `orca plugin update <key> --json` for this plugin, once the panel
 * names the release it offered (`requested`). When the update lands, Orca
 * restarts this worker, often before the command answers: the command runs
 * detached so it outlives the worker, and the panel then asks the new
 * worker which version it is.
 * @param {Where & { requested?: string, spawnImpl?: typeof spawn }} [options]
 * @returns {Promise<UpdateResult>}
 */
export function runUpdate({ requested, spawnImpl = spawn, ...where } = {}) {
  if (updateInFlight) {
    if (requested && requested === updateTarget) return updateInFlight;
    return Promise.resolve({ ok: false, error: 'An update is already running.' });
  }
  const found = locate(where);
  const status = statusFrom(where, found);
  if (!status.canUpdate) return Promise.resolve({ ...status, ok: false, error: status.reason || 'This copy can’t update itself.' });
  if (!status.updateAvailable || !status.latest) return Promise.resolve({ ...status, ok: false, error: 'No newer release to install.' });
  if (requested && compareVersions(requested, status.latest) !== 0) {
    return Promise.resolve({ ...status, ok: false, error: `v${status.latest} is now the newest release. Try again.` });
  }

  const cli = findOrcaCli(where);
  const key = found.key;
  const target = status.latest;
  updateTarget = target;
  updateInFlight = new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    /** @param {UpdateResult} result */
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lastUpdate = { ok: result.ok, error: result.error };
      updateInFlight = null;
      updateTarget = null;
      resolve(result);
    };
    const windows = (where.platform || process.platform) === 'win32';
    let child;
    try {
      // The key is checked against PLUGIN_KEY_RE; a .cmd needs a shell on Windows.
      child = windows
        ? spawnImpl(`"${cli}" plugin update ${key} --json`, { shell: true, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
        : spawnImpl(cli, ['plugin', 'update', key, '--json'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (err) {
      finish({ ok: false, error: `Update failed: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      finish({ ok: false, error: 'orca plugin update took too long and was stopped. Try again.' });
    }, UPDATE_TIMEOUT_MS);
    child.unref?.();
    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
    });
    child.on('error', (/** @type {any} */ err) => {
      finish({ ok: false, error: err?.code === 'ENOENT' ? `Couldn’t run Orca’s orca command. Run orca plugin update ${key} in a terminal.` : `Update failed: ${err?.message || err}` });
    });
    child.on('close', () => finish(readUpdateReply(stdout, key, target)));
  });
  return updateInFlight;
}
