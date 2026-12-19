import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import activate, { pickHostSessionId } from '../worker/main.mjs';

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
  assert.deepEqual([...handlers.keys()], ['activity.snapshot', 'context.snapshot', 'context.sessions']);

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

test('follows the running session in the workspace Orca has focused', () => {
  const sessions = [
    { sessionId: 'other-newest', workspaceId: 'ws-b', running: true },
    { sessionId: 'focused-done', workspaceId: 'ws-a', running: false },
    { sessionId: 'focused-running', workspaceId: 'ws-a', running: true },
    { sessionId: 'focused-older', workspaceId: 'ws-a', running: true }
  ];
  assert.equal(pickHostSessionId(sessions, 'ws-a'), 'focused-running');
  assert.equal(pickHostSessionId(sessions, 'ws-b'), 'other-newest');
  // A focused tab with nothing running (or no focus at all) keeps the newest running session.
  assert.equal(pickHostSessionId(sessions, 'ws-c'), 'other-newest');
  assert.equal(pickHostSessionId(sessions, ''), 'other-newest');
  assert.equal(pickHostSessionId([{ sessionId: 'x', running: false }], ''), '');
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
  process.env.HOME = mkdtempSync(join(tmpdir(), 'ci-worker-'));
  try {
    const result = await handlers.get('context.sessions')({ limit: 1 }, { signal: new AbortController().signal });
    assert.deepEqual(calls.sort(), ['agent.listSessions', 'workspace.readContext']);
    assert.equal(result.current, '');
  } finally {
    process.env.HOME = previousHome;
  }
});
