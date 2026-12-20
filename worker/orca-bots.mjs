// Orca bots and Orca's own artwork, read-only, for the Activity panel's rows.
//
// A bot lives in ~/.orca/bots/<folder>, with a bot.json holding its id, name,
// agent and avatar ("mascot:F1" for one of Orca's mascots). Its agent sessions
// run in that folder, so a session's working directory names its bot.
//
// The mascots (and agent logos, orca-agent-icons.mjs) are not copied into this plugin: they are read
// from the Orca app installed on this computer (its app.asar archive), and
// only shown inside Orca's own panels. Anything missing or laid out
// differently yields nothing, and the panel falls back to an initial.
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

// Inside Orca the worker runs on Electron, whose fs shows app.asar as a
// folder; its unpatched fs ('original-fs') reads the archive as the file it is.
const rawFs = (() => {
  const require = createRequire(import.meta.url);
  try {
    return require('original-fs');
  } catch {
    return require('node:fs');
  }
})();

const MASCOT_CODE = /^[A-Z][0-9]{1,2}$/;
const MAX_ASSET_BYTES = 256 * 1024;
const BOTS_CACHE_MS = 5_000;

let botsCache = { at: 0, home: '', bots: new Map() };
let asarCache = { path: '', mtimeMs: 0, header: null, base: 0 };
const assetCache = new Map();

function botsDir(home) {
  return join(home, '.orca', 'bots');
}

/** Orca's bots on this computer, by home folder: { id, name, agent, avatar }. */
export function readOrcaBots({ home = homedir(), now = Date.now() } = {}) {
  if (botsCache.home === home && now - botsCache.at < BOTS_CACHE_MS) return botsCache.bots;
  const bots = new Map();
  let folders = [];
  try {
    folders = readdirSync(botsDir(home), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    folders = [];
  }
  for (const folder of folders.slice(0, 200)) {
    try {
      const raw = JSON.parse(readFileSync(join(botsDir(home), folder, 'bot.json'), 'utf8'));
      if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue;
      bots.set(folder, {
        id: typeof raw.id === 'string' ? raw.id : folder,
        name: raw.name.trim().slice(0, 80),
        agent: typeof raw.agent === 'string' ? raw.agent : '',
        avatar: typeof raw.avatar === 'string' ? raw.avatar : null
      });
    } catch {
      // Not a bot home, or one being written: skip it.
    }
  }
  botsCache = { at: now, home, bots };
  return bots;
}

/** The bot whose home a working directory is in, or null. */
export function botForCwd(cwd, bots, { home = homedir() } = {}) {
  if (typeof cwd !== 'string' || !cwd) return null;
  const root = botsDir(home) + sep;
  const path = resolve(cwd);
  if (!path.startsWith(root)) return null;
  const folder = path.slice(root.length).split(sep)[0];
  const bot = bots.get(folder);
  return bot ? { ...bot, folder } : null;
}

/** The mascot code of a bot's avatar ("mascot:F1" -> "F1"), or ''. */
export function mascotCode(avatar) {
  if (typeof avatar !== 'string' || !avatar.startsWith('mascot:')) return '';
  const code = avatar.slice('mascot:'.length);
  return MASCOT_CODE.test(code) ? code : '';
}

function appResourceDirs() {
  const dirs = [];
  if (process.resourcesPath) dirs.push(process.resourcesPath);
  // The worker's own runtime inside Orca.app (…/Contents/Frameworks/… or …/Contents/MacOS/…).
  const exec = process.execPath || '';
  const contents = exec.indexOf('.app/Contents/');
  if (contents > 0) dirs.push(join(exec.slice(0, contents + '.app/Contents/'.length), 'Resources'));
  dirs.push('/Applications/Orca.app/Contents/Resources', join(homedir(), 'Applications', 'Orca.app', 'Contents', 'Resources'));
  return [...new Set(dirs)];
}

function findAsar() {
  for (const dir of appResourceDirs()) {
    const path = join(dir, 'app.asar');
    try {
      const stat = rawFs.statSync(path);
      if (stat.isFile()) return { path, mtimeMs: stat.mtimeMs };
    } catch {}
  }
  return null;
}

function readBytes(fd, position, length) {
  const buffer = Buffer.alloc(length);
  const read = rawFs.readSync(fd, buffer, 0, length, position);
  return buffer.subarray(0, read);
}

/** The archive's file index (cached until Orca is updated). */
function asarHeader() {
  const found = findAsar();
  if (!found) return null;
  if (asarCache.path === found.path && asarCache.mtimeMs === found.mtimeMs) return asarCache;
  const fd = rawFs.openSync(found.path, 'r');
  try {
    // Chromium pickle: [4][header size][payload size][json length][json…].
    const head = readBytes(fd, 0, 16);
    const headerSize = head.readUInt32LE(4);
    const jsonLength = head.readUInt32LE(12);
    if (jsonLength <= 0 || jsonLength > 64 * 1024 * 1024) return null;
    const header = JSON.parse(readBytes(fd, 16, jsonLength).toString('utf8'));
    asarCache = { path: found.path, mtimeMs: found.mtimeMs, header, base: 8 + headerSize };
    assetCache.clear();
    return asarCache;
  } catch {
    return null;
  } finally {
    rawFs.closeSync(fd);
  }
}

function entryAt(header, parts) {
  let node = header;
  for (const part of parts) {
    node = node?.files?.[part];
    if (!node) return null;
  }
  return node;
}

function readEntry(archive, parts) {
  const entry = entryAt(archive.header, parts);
  if (!entry || entry.files || !Number.isFinite(entry.size) || entry.size > MAX_ASSET_BYTES) return null;
  if (entry.unpacked) {
    try {
      return rawFs.readFileSync(join(`${archive.path}.unpacked`, ...parts));
    } catch {
      return null;
    }
  }
  const offset = Number(entry.offset);
  if (!Number.isFinite(offset)) return null;
  const fd = rawFs.openSync(archive.path, 'r');
  try {
    return readBytes(fd, archive.base + offset, entry.size);
  } finally {
    rawFs.closeSync(fd);
  }
}

function svgDataUrl(bytes) {
  if (!bytes) return '';
  const text = bytes.toString('utf8');
  // Shown through <img>, where an SVG runs no script; still, take SVG only.
  if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/.test(text)) return '';
  return `data:image/svg+xml;base64,${bytes.toString('base64')}`;
}

function cachedAsset(key, load) {
  const archive = asarHeader();
  if (!archive) return '';
  if (!assetCache.has(key)) {
    let url = '';
    try {
      url = load(archive);
    } catch {
      url = '';
    }
    assetCache.set(key, url);
  }
  return assetCache.get(key);
}

/** One of Orca's bot mascots as an SVG data URL, or ''. */
export function mascotImage(code) {
  if (!MASCOT_CODE.test(code || '')) return '';
  return cachedAsset(`mascot:${code}`, (archive) => {
    const assets = entryAt(archive.header, ['out', 'renderer', 'assets'])?.files || {};
    const name = Object.keys(assets).find((file) => new RegExp(`^${code}-[A-Za-z0-9_-]+\\.svg$`).test(file));
    return name ? svgDataUrl(readEntry(archive, ['out', 'renderer', 'assets', name])) : '';
  });
}

/** A file in Orca's renderer assets folder whose name matches, as bytes; for agent-icons. */
export function readRendererAsset(match) {
  const archive = asarHeader();
  if (!archive) return null;
  const assets = entryAt(archive.header, ['out', 'renderer', 'assets'])?.files || {};
  const name = Object.keys(assets).find((file) => (typeof match === 'string' ? file === match : match.test(file)));
  return name ? { name, bytes: readEntry(archive, ['out', 'renderer', 'assets', name]), version: `${archive.path}:${archive.mtimeMs}` } : null;
}

/** For tests: forget cached bots and artwork. */
export function resetOrcaBotsCache() {
  botsCache = { at: 0, home: '', bots: new Map() };
  asarCache = { path: '', mtimeMs: 0, header: null, base: 0 };
  assetCache.clear();
}

