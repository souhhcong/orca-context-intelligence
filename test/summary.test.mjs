import test from 'node:test';
import assert from 'node:assert/strict';
import { DISPLAY_SESSION_LIMIT, summarizeSessions } from '../worker/summary.mjs';

test('summarizes tokens and message totals for agent sources', () => {
  const snapshot = summarizeSessions({
    truncated: true,
    sessions: [
      { sessionId: 'one', agent: 'Claude Code', updatedAt: 20, totalTokens: 1200, messageCount: 4, running: true },
      { sessionId: 'two', agent: 'Codex', updatedAt: 10, totalTokens: 800, messageCount: 3 },
      { sessionId: 'three', agent: 'Claude Code', updatedAt: 30, totalTokens: 500, messageCount: 2 }
    ]
  });

  assert.equal(snapshot.totalSessions, 3);
  assert.equal(snapshot.totalTokens, 2500);
  assert.equal(snapshot.messageCount, 9);
  assert.equal(snapshot.runningCount, 1);
  assert.equal(snapshot.truncated, true);
  assert.deepEqual(snapshot.agents, [
    { name: 'Claude Code', sessions: 2, tokens: 1700 },
    { name: 'Codex', sessions: 1, tokens: 800 }
  ]);
  assert.deepEqual(snapshot.sessions.map((session) => session.updatedAt), [30, 20, 10]);
});

test('normalizes malformed fields and caps recent sessions', () => {
  const snapshot = summarizeSessions({
    sessions: [
      { sessionId: 'bad', agent: '', title: '', totalTokens: -1, messageCount: Number.NaN, updatedAt: 'later' },
      ...Array.from({ length: DISPLAY_SESSION_LIMIT + 1 }, (_, index) => ({
        sessionId: String(index),
        agent: 'Gemini',
        title: `Session ${index}`,
        totalTokens: 1,
        updatedAt: index
      }))
    ]
  });

  assert.equal(snapshot.totalSessions, DISPLAY_SESSION_LIMIT + 2);
  assert.equal(snapshot.totalTokens, DISPLAY_SESSION_LIMIT + 1);
  assert.equal(snapshot.messageCount, 0);
  assert.equal(snapshot.sessions.length, DISPLAY_SESSION_LIMIT);
  assert.equal(snapshot.agents.at(-1).name, 'Unknown agent');
});
