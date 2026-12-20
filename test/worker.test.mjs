import './isolate-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import activate, { pickHostSessionIds } from '../worker/main.mjs';
import { listTelemetrySessions } from '../worker/telemetry.mjs';
import { FIXTURES, SOURCE_ENV, clock } from './fixtures/sources.mjs';
import { CLAUDE_TAB, CODEX_TAB, orcaData } from './fixtures/orca-state.mjs';


test('registers activity and context panel requests', async () => {
  const handlers = new Map();
  const calls = [];
  const abortController = new AbortController();
  const orca = {
    panels: {
      handle(name, handler) {
        handlers.set(name, handler);
      }
    },
    host: {
      has: (method) => method === 'agent.listSessions',
      async call(method, params, options) {
        calls.push({ method, params, options });
        return {
          truncated: false,
          sessions: [
            { sessionId: 'claude-1', agent: 'Claude Code', updatedAt: 20, totalTokens: 10, messageCount: 2 },
            { sessionId: 'codex-1', agent: 'Codex', updatedAt: 30, totalTokens: 20, messageCount: 3 }
          ]
        };
      }
    },
    log: (message) => assert.fail(message)
  };

  activate(orca);
  assert.deepEqual([...handlers.keys()], ['activity.snapshot', 'activity.startup', 'context.snapshot', 'context.sessions', 'context.focus', 'context.updateStatus', 'context.update']);

  const activity = await handlers.get('activity.snapshot')(undefined, {
    signal: abortController.signal
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'agent.listSessions');
  assert.deepEqual(calls[0].params, { limit: 200 });
  assert.equal(calls[0].options.signal, abortController.signal);
  assert.equal(activity.totalTokens, 30);
  assert.deepEqual(activity.agents.map((agent) => agent.name), ['Codex', 'Claude Code']);

  const snapshot = await handlers.get('context.snapshot')({ conversationId: 'invalid' });
  assert.equal(snapshot.hasData, false);
});

test('reports when Orca does not offer Agent Session History', async () => {
  let handler;
  const orca = {
    panels: { handle(name, fn) { if (name === 'activity.snapshot') handler = fn; } },
    host: { has: () => false, call: () => assert.fail('must not call an unavailable host API') }
  };

  activate(orca);
  await assert.rejects(handler(undefined, { signal: new AbortController().signal }), /does not provide Agent Session History/);
});

test('offers the sessions running in the workspace Orca has focused', () => {
  const sessions = [
    { sessionId: 'other-newest', workspaceId: 'ws-b', running: true },
    { sessionId: 'focused-done', workspaceId: 'ws-a', running: false },
    { sessionId: 'focused-running', workspaceId: 'ws-a', running: true },
    { sessionId: 'focused-older', workspaceId: 'ws-a', running: true }
  ];
  assert.deepEqual(pickHostSessionIds(sessions, 'ws-a'), ['focused-running', 'focused-older']);
  assert.deepEqual(pickHostSessionIds(sessions, 'ws-b'), ['other-newest']);
  // A focused tab with nothing running (or no focus at all) offers every running session.
  assert.deepEqual(pickHostSessionIds(sessions, 'ws-c'), ['other-newest', 'focused-running', 'focused-older']);
  assert.deepEqual(pickHostSessionIds(sessions, ''), ['other-newest', 'focused-running', 'focused-older']);
  assert.deepEqual(pickHostSessionIds([{ sessionId: 'x', running: false }], ''), []);
});

test('of two agents open in one workspace, follows the one that wrote last', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ci-two-agents-'));
  const saved = Object.fromEntries(SOURCE_ENV.map((name) => [name, process.env[name]]));
  for (const name of SOURCE_ENV) delete process.env[name];
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const fixture = (source) => FIXTURES.find((entry) => entry.source === source);
  const now = Date.now();
  const claudeId = fixture('claude').write(home, clock(now - 60 * 60_000));
  const codexId = fixture('codex').write(home, clock(now));
  const hostSessionIds = [claudeId, codexId];
  // Orca lists the Claude chat first; the Codex transcript is the fresher one.
  assert.equal(listTelemetrySessions({ homeDir: home, limit: 0, hostSessionIds }).current, `codex|${encodeURIComponent(codexId)}`);
  // The user switches back and prompts Claude: its transcript is now the newest.
  fixture('claude').write(home, clock(now + 60 * 60_000));
  assert.equal(listTelemetrySessions({ homeDir: home, limit: 0, hostSessionIds }).current, `claude|${encodeURIComponent(claudeId)}`);
});

test('asks Orca for the focused workspace when listing sessions', async () => {
  const handlers = new Map();
  const calls = [];
  const orca = {
    panels: { handle: (name, fn) => handlers.set(name, fn) },
    host: {
      has: (method) => ['agent.listSessions', 'workspace.readContext'].includes(method),
      async call(method) {
        calls.push(method);
        if (method === 'workspace.readContext') return { workspaceId: 'ws-a', branch: 'main', displayName: 'A', terminals: [] };
        return { truncated: false, sessions: [] };
      }
    },
    log: () => {}
  };
  activate(orca);
  // An empty home, so listing reads no real session files.
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), 'ci-worker-'));
  try {
    const result = await handlers.get('context.sessions')({ limit: 1 }, { signal: new AbortController().signal });
    assert.deepEqual(calls.sort(), ['agent.listSessions', 'workspace.readContext']);
    assert.equal(result.current, '');
  } finally {
    // Assigning undefined would store the string "undefined".
    for (const [name, value] of [['HOME', previousHome], ['USERPROFILE', previousProfile]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('follows the agent tab Orca has focused, over the fresher transcript', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'ci-focused-tab-'));
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, ORCA_USER_DATA_PATH: process.env.ORCA_USER_DATA_PATH };
  const savedSources = Object.fromEntries(SOURCE_ENV.map((name) => [name, process.env[name]]));
  for (const name of SOURCE_ENV) delete process.env[name];
  t.after(() => {
    for (const [name, value] of Object.entries({ ...savedSources, ...saved })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  const fixture = (source) => FIXTURES.find((entry) => entry.source === source);
  const now = Date.now();
  const claudeId = fixture('claude').write(home, clock(now - 60 * 60_000));
  const codexId = fixture('codex').write(home, clock(now));
  // os.homedir() reads USERPROFILE on Windows.
  process.env.HOME = process.env.USERPROFILE = home;

  const handlers = new Map();
  const orca = {
    panels: { handle: (name, fn) => handlers.set(name, fn) },
    host: {
      has: (method) => ['agent.listSessions', 'workspace.readContext'].includes(method),
      async call(method) {
        if (method === 'workspace.readContext') return { workspaceId: 'identity:wt2:local:inst-demo', terminals: [] };
        return {
          truncated: false,
          sessions: [
            { sessionId: codexId, agent: 'codex', workspaceId: 'identity:wt2:local:inst-demo', running: true },
            { sessionId: claudeId, agent: 'claude', workspaceId: 'identity:wt2:local:inst-demo', running: true }
          ]
        };
      }
    },
    log: () => {}
  };
  activate(orca);
  const signal = new AbortController().signal;
  const nativeIds = { codex: codexId, claude: claudeId };

  // The Claude tab is focused, though Codex wrote last.
  process.env.ORCA_USER_DATA_PATH = orcaData(t, { activeTabId: CLAUDE_TAB.id, nativeIds });
  assert.equal((await handlers.get('context.sessions')({ limit: 0 }, { signal })).current, `claude|${encodeURIComponent(claudeId)}`);
  assert.deepEqual(await handlers.get('context.focus')({}, { signal }), {
    workspaceId: 'identity:wt2:local:inst-demo', tabId: CLAUDE_TAB.id, sessionId: claudeId
  });

  // The user clicks the Codex tab.
  process.env.ORCA_USER_DATA_PATH = orcaData(t, { activeTabId: CODEX_TAB.id, nativeIds });
  assert.equal((await handlers.get('context.sessions')({ limit: 0 }, { signal })).current, `codex|${encodeURIComponent(codexId)}`);
  assert.equal((await handlers.get('context.focus')({}, { signal })).tabId, CODEX_TAB.id);
});
