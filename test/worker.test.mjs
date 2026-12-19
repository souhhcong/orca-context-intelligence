import test from 'node:test';
import assert from 'node:assert/strict';
import activate from '../worker/main.mjs';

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
