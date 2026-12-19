// The in-panel Update: finding this install, its newest release, and
// running `orca plugin update <key>` for it (worker/self-update.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TAGS_API,
  catalogLatest,
  checkForUpdate,
  compareVersions,
  findOrcaCli,
  installSource,
  pluginKey,
  readUpdateReply,
  resetUpdateState,
  runUpdate
} from '../worker/self-update.mjs';

const KEY = 'souhhcong.context-intelligence';
const CLI = '/Applications/Orca.app/Contents/Resources/bin/orca';
const EXEC = '/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper';
const found = (path) => path === CLI;

/** An Orca data folder with this plugin installed at `version` from `source`. */
function install(t, { version = '0.3.1', source = { kind: 'git', url: 'https://github.com/souhhcong/orca-context-intelligence' }, catalog } = {}) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'ci-self-update-'));
  t.after(() => rmSync(userDataDir, { recursive: true, force: true }));
  const root = join(userDataDir, 'plugins', KEY, 'a1b2c3');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'orca-plugin.json'), JSON.stringify({ id: 'context-intelligence', version }));
  writeFileSync(join(userDataDir, 'plugins', 'plugins.lock.json'), JSON.stringify({ plugins: { [KEY]: { source } } }));
  if (catalog) {
    const dir = join(userDataDir, 'plugins-data', 'marketplaces', 'snapshots');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'community.v2.json'), JSON.stringify({ marketplace: { plugins: catalog } }));
    writeFileSync(join(dir, 'broken.v2.json'), '{ not json');
  }
  return { userDataDir, root, execPath: EXEC, platform: 'darwin', env: {}, exists: found };
}

function tagsFetch(names, calls = []) {
  return async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => names.map((name) => ({ name })) };
  };
}

/** A child process that prints `stdout` and exits. */
function fakeSpawn(stdout, calls = []) {
  return (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.unref = () => {};
    child.kill = () => {};
    setImmediate(() => {
      if (stdout !== null) child.stdout.emit('data', stdout);
      child.emit('close', stdout === null ? 1 : 0);
    });
    return child;
  };
}

test.beforeEach(() => resetUpdateState());

test('versions compare numerically, prereleases below their release', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('v0.3.1', '0.3.1'), 0);
  assert.equal(compareVersions('0.4.0-beta.1', '0.4.0'), -1);
});

test('the plugin key comes from where Orca installed it; a dev folder has none', (t) => {
  const where = install(t);
  assert.equal(pluginKey(where), KEY);
  assert.equal(pluginKey({ root: process.cwd(), userDataDir: where.userDataDir }), '');
  assert.deepEqual(installSource(KEY, where.userDataDir), { kind: 'git', url: 'https://github.com/souhhcong/orca-context-intelligence', path: '' });
  assert.equal(installSource('someone.else', where.userDataDir), null);
});

test('finds the orca command inside the app the worker runs in', () => {
  assert.equal(findOrcaCli({ execPath: EXEC, platform: 'darwin', env: {}, exists: found }), CLI);
  assert.equal(findOrcaCli({ execPath: EXEC, platform: 'darwin', env: {}, exists: () => false }), '');
  assert.equal(
    findOrcaCli({ execPath: '/opt/Orca/orca', platform: 'linux', env: {}, exists: (p) => p === '/opt/Orca/resources/bin/orca' }),
    '/opt/Orca/resources/bin/orca'
  );
  assert.equal(
    findOrcaCli({ execPath: 'C:\\Orca\\Orca.exe', platform: 'win32', env: {}, exists: (p) => p === 'C:\\Orca\\resources\\bin\\orca.cmd' }),
    'C:\\Orca\\resources\\bin\\orca.cmd'
  );
  assert.equal(findOrcaCli({ execPath: EXEC, platform: 'darwin', env: { ORCA_CLI_BIN_DIR: '/x/bin' }, exists: (p) => p === '/x/bin/orca' }), '/x/bin/orca');
});

test('a catalog install reads the newest release from Orca’s catalog copy, never GitHub', async (t) => {
  const where = install(t, {
    source: { kind: 'catalog', bundleId: 'b' },
    catalog: [
      { id: 'other.plugin', releases: [{ version: '9.9.9' }] },
      { id: KEY, releases: [{ version: '0.3.0' }, { version: '0.3.2' }, { version: 'junk' }] }
    ]
  });
  assert.equal(catalogLatest(KEY, where.userDataDir), '0.3.2');
  const status = await checkForUpdate({ ...where, fetchImpl: () => assert.fail('no network for a catalog install') });
  assert.equal(status.source, 'catalog');
  assert.equal(status.latest, '0.3.2');
  assert.equal(status.updateAvailable, true);
  assert.equal(status.canUpdate, true);
});

test('a folder install offers the version in its folder, which orca plugin update copies again', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'ci-self-update-src-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'orca-plugin.json'), JSON.stringify({ version: '0.3.3' }));
  const where = install(t, { version: '0.3.2', source: { kind: 'local-path', path: folder } });
  const status = await checkForUpdate({ ...where, fetchImpl: () => assert.fail('no network for a folder install') });
  assert.equal(status.source, 'local-path');
  assert.equal(status.latest, '0.3.3');
  assert.equal(status.updateAvailable, true);
  rmSync(join(folder, 'orca-plugin.json'));
  assert.equal((await checkForUpdate(where)).updateAvailable, false, 'a missing folder offers nothing');
});

test('a GitHub install asks for tags at most once per 6 hours', async (t) => {
  const where = install(t);
  const calls = [];
  const fetchImpl = tagsFetch(['v0.3.1', 'v0.3.2', 'v0.10.0-beta.1', 'latest'], calls);
  const first = await checkForUpdate({ ...where, nowMs: 1_000, fetchImpl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, TAGS_API);
  assert.equal(calls[0].init.headers['Cache-Control'], 'no-cache');
  assert.equal(first.latest, '0.10.0-beta.1');
  assert.equal(first.updateAvailable, true);
  await checkForUpdate({ ...where, nowMs: 1_000 + 3_600_000, fetchImpl });
  assert.equal(calls.length, 1, 'cached');
  await checkForUpdate({ ...where, nowMs: 1_000 + 6 * 3_600_000 + 1, fetchImpl });
  assert.equal(calls.length, 2, 'expired');
  await checkForUpdate({ ...where, local: true, nowMs: 1e12, fetchImpl });
  assert.equal(calls.length, 2, 'local never asks');
});

test('a failed check says why and backs off', async (t) => {
  const where = install(t);
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return { ok: false, status: 403, json: async () => ({}) };
  };
  const status = await checkForUpdate({ ...where, nowMs: 0, fetchImpl });
  assert.match(status.error, /rate limit/);
  assert.equal(status.updateAvailable, false);
  await checkForUpdate({ ...where, nowMs: 60_000, fetchImpl });
  assert.equal(calls, 1);
});

test('a development copy can’t update itself', async () => {
  const status = await checkForUpdate({ local: true, root: process.cwd(), userDataDir: tmpdir() });
  assert.equal(status.pluginKey, null);
  assert.equal(status.canUpdate, false);
  assert.match(status.reason, /development copy/);
  const result = await runUpdate({ root: process.cwd(), userDataDir: tmpdir(), spawnImpl: () => assert.fail('nothing to run') });
  assert.equal(result.ok, false);
});

test('Orca’s JSON replies become a result; approval is never given for the user', () => {
  assert.deepEqual(readUpdateReply('{"ok":true,"result":{}}', KEY, '0.3.2'), { ok: true, current: '0.3.2' });
  const approval = readUpdateReply(JSON.stringify({
    ok: false,
    error: {
      code: 'approval_required',
      message: 'needs approval',
      data: { pluginKey: KEY, nextSteps: [`Review, then run \`orca plugin update ${KEY} --json --approve ap1-abc\``] }
    }
  }), KEY, '0.3.2');
  assert.equal(approval.ok, false);
  assert.equal(approval.approveCommand, `orca plugin update ${KEY} --approve ap1-abc`);
  assert.match(approval.error, /approval/);
  assert.deepEqual(readUpdateReply('{"ok":false,"error":{"code":"git_auth_failed","message":"no access"}}', KEY, '0.3.2'), { ok: false, error: 'Update failed: no access' });
  assert.match(readUpdateReply('', KEY, '0.3.2').error, /no reason/);
});

test('Update runs orca plugin update for this plugin only', async (t) => {
  const where = install(t);
  await checkForUpdate({ ...where, nowMs: 0, fetchImpl: tagsFetch(['v0.3.2']) });
  const calls = [];
  const result = await runUpdate({ ...where, requested: '0.3.2', spawnImpl: fakeSpawn('{"ok":true}', calls) });
  assert.deepEqual(result, { ok: true, current: '0.3.2' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, CLI);
  assert.deepEqual(calls[0].args, ['plugin', 'update', KEY, '--json']);
  assert.ok(!calls[0].args.includes('--approve'));
  assert.ok(!calls[0].args.includes('--all'));
});

test('Update refuses a stale request and a second click while one runs', async (t) => {
  const where = install(t);
  await checkForUpdate({ ...where, nowMs: 0, fetchImpl: tagsFetch(['v0.3.3']) });
  const stale = await runUpdate({ ...where, requested: '0.3.2', spawnImpl: () => assert.fail('stale') });
  assert.match(stale.error, /0\.3\.3 is now the newest/);

  const calls = [];
  const first = runUpdate({ ...where, requested: '0.3.3', spawnImpl: fakeSpawn('{"ok":true}', calls) });
  const again = runUpdate({ ...where, requested: '0.3.3', spawnImpl: fakeSpawn('{"ok":true}', calls) });
  const other = await runUpdate({ ...where, requested: '0.3.4', spawnImpl: fakeSpawn('{"ok":true}', calls) });
  assert.equal(again, first, 'the same release joins the running update');
  assert.match(other.error, /already running/);
  await first;
  assert.equal(calls.length, 1);
});

test('Update reports a missing orca command and up-to-date installs', async (t) => {
  const where = install(t, { version: '0.3.2' });
  await checkForUpdate({ ...where, nowMs: 0, fetchImpl: tagsFetch(['v0.3.2']) });
  const none = await runUpdate({ ...where, spawnImpl: () => assert.fail('nothing newer') });
  assert.equal(none.error, 'No newer release to install.');

  const old = install(t, { version: '0.3.1' });
  const missing = await runUpdate({ ...old, exists: () => false, spawnImpl: () => assert.fail('no cli') });
  assert.equal(missing.canUpdate, false);
  assert.match(missing.error, /orca plugin update souhhcong\.context-intelligence/);
});
