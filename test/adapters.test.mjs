import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanGeminiSessions } from '../vendor/orca-turn-metrics/src/adapters/gemini.ts';
import { isOpenClawTranscriptFile, scanOpenClawSessions } from '../vendor/orca-turn-metrics/src/adapters/pi.ts';
import { scanCopilotSessions } from '../vendor/orca-turn-metrics/src/adapters/copilot.ts';

function tempHome(t, prefix) {
  const home = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

const jsonl = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;

function iso(msAgo) {
  return new Date(Date.now() - msAgo).toISOString();
}

// Written the way Gemini CLI's ChatRecordingService writes a session: a
// metadata line, then every message appended again, whole and under the same
// id, each time it changes (pushMessage), plus $set / $patch / $rewindTo lines.
test('Gemini CLI .jsonl counts each message once, at its latest version', (t) => {
  const home = tempHome(t, 'gemini-jsonl-');
  const chats = join(home, '.gemini', 'tmp', 'proj-hash', 'chats');
  mkdirSync(chats, { recursive: true });

  const tokens1 = { input: 12_000, output: 300, cached: 10_000, thoughts: 50, tool: 0, total: 12_350 };
  const tokens2 = { input: 13_000, output: 200, cached: 12_000, thoughts: 0, tool: 0, total: 13_200 };
  const user1 = { id: 'u1', timestamp: iso(60_000), type: 'user', content: [{ text: 'Fix the parser' }] };
  const reply1 = { id: 'g1', timestamp: iso(55_000), type: 'gemini', content: '', model: 'gemini-2.5-pro' };
  const call = { id: 'call-1', name: 'read_file', args: { path: 'a.ts' } };

  writeFileSync(join(chats, 'session-2026-12-19T10-00-abcd1234.jsonl'), jsonl([
    { sessionId: 'gem-session-1', projectHash: 'proj-hash', startTime: iso(61_000), lastUpdated: iso(61_000), kind: 'main' },
    user1,
    reply1,
    // recordMessageTokens: the reply again, now with its tokens.
    { ...reply1, tokens: tokens1 },
    // recordToolCalls: the same reply again, tokens and all, plus tool calls.
    { ...reply1, tokens: tokens1, toolCalls: [{ ...call, status: 'executing' }] },
    // ...and again once the tool result lands.
    { ...reply1, tokens: tokens1, toolCalls: [{ ...call, status: 'success', result: [] }] },
    { $set: { lastUpdated: iso(50_000) } },
    { $patch: { id: 'g1', content: 'Done.' } },
    { id: 'u2', timestamp: iso(40_000), type: 'user', content: [{ text: 'Now add tests' }] },
    { id: 'g2', timestamp: iso(35_000), type: 'gemini', content: 'Added.', model: 'gemini-2.5-pro', tokens: tokens2 },
    { id: 'g2', timestamp: iso(35_000), type: 'gemini', content: 'Added.', model: 'gemini-2.5-pro', tokens: tokens2 }
  ]));

  const sessions = scanGeminiSessions(home, 10, 86_400_000);
  assert.equal(sessions.length, 1);
  const [session] = sessions;
  assert.equal(session.sessionId, 'gem-session-1');
  assert.equal(session.turnCount, 2);
  assert.equal(session.totals.cached, 22_000, 'cached input of g1 + g2, once each');
  assert.equal(session.totals.input, 3_000, 'uncached input of g1 + g2, once each');
  assert.equal(session.totals.output, 550, 'output incl. thoughts of g1 + g2, once each');
  assert.equal(session.latestContext.cached, 12_000);
});

test('Gemini CLI keeps counting rewound calls and reads $set message lists', (t) => {
  const home = tempHome(t, 'gemini-rewind-');
  const chats = join(home, '.gemini', 'tmp', 'proj-hash', 'chats');
  mkdirSync(chats, { recursive: true });
  const tokens = { input: 1_000, output: 100, cached: 0, thoughts: 0, tool: 0, total: 1_100 };
  const u1 = { id: 'u1', timestamp: iso(50_000), type: 'user', content: [{ text: 'First try' }] };
  const g1 = { id: 'g1', timestamp: iso(45_000), type: 'gemini', content: 'A', model: 'gemini-2.5-pro', tokens };
  const u2 = { id: 'u2', timestamp: iso(30_000), type: 'user', content: [{ text: 'Second try' }] };
  const g2 = { id: 'g2', timestamp: iso(25_000), type: 'gemini', content: 'B', model: 'gemini-2.5-pro', tokens };

  writeFileSync(join(chats, 'session-rewind.jsonl'), jsonl([
    { sessionId: 'gem-rewind', projectHash: 'proj-hash', startTime: iso(51_000), kind: 'main' },
    u1,
    g1,
    // The user rewinds: g1's call was still made and billed.
    { $rewindTo: 'u1' },
    // A full-history $set repeats u1 and adds the rest.
    { $set: { messages: [u1, g1, u2, g2] } }
  ]));

  const [session] = scanGeminiSessions(home, 10, 86_400_000);
  assert.equal(session.turnCount, 2);
  assert.equal(session.totals.input, 2_000, 'g1 and g2 once each');
  assert.equal(session.totals.output, 200);
});

test('Gemini CLI lists a resumed legacy .json session once', (t) => {
  const home = tempHome(t, 'gemini-legacy-');
  const chats = join(home, '.gemini', 'tmp', 'proj-hash', 'chats');
  mkdirSync(chats, { recursive: true });
  const tokens = { input: 2_000, output: 100, cached: 0, thoughts: 0, tool: 0, total: 2_100 };
  const messages = [
    { id: 'u1', timestamp: iso(40_000), type: 'user', content: [{ text: 'Hello' }] },
    { id: 'g1', timestamp: iso(35_000), type: 'gemini', content: 'Hi', model: 'gemini-2.5-pro', tokens }
  ];
  // Resuming copies the legacy file into `<name>.jsonl` and leaves the original.
  writeFileSync(join(chats, 'session-legacy.json'), JSON.stringify({
    sessionId: 'gem-legacy', projectHash: 'proj-hash', startTime: iso(41_000), lastUpdated: iso(35_000), messages
  }));
  writeFileSync(join(chats, 'session-legacy.jsonl'), jsonl([
    { sessionId: 'gem-legacy', projectHash: 'proj-hash', startTime: iso(41_000), kind: 'main' },
    ...messages
  ]));

  const sessions = scanGeminiSessions(home, 10, 86_400_000);
  assert.deepEqual(sessions.map((s) => s.sessionId), ['gem-legacy']);
  assert.equal(sessions[0].totals.input, 2_000);
});

// OpenClaw stores `<id>.checkpoint.<uuid>.jsonl` (the transcript before a
// compaction) and `*.trajectory.jsonl` next to the live transcript.
test('OpenClaw ignores compaction checkpoints and trajectory files', (t) => {
  const home = tempHome(t, 'openclaw-');
  const sessions = join(home, '.openclaw', 'agents', 'main', 'sessions');
  mkdirSync(sessions, { recursive: true });
  const transcript = jsonl([
    { type: 'session', id: 'claw-1', cwd: '/proj/claw', timestamp: iso(40_000) },
    { type: 'message', timestamp: iso(40_000), message: { role: 'user', content: 'Refactor auth' } },
    {
      type: 'message',
      timestamp: iso(35_000),
      message: { role: 'assistant', model: 'claude-sonnet-4-5', usage: { input: 500, cacheRead: 2_000, cacheWrite: 100, output: 300 } }
    }
  ]);
  writeFileSync(join(sessions, 'claw-1.jsonl'), transcript);
  writeFileSync(join(sessions, 'claw-1.checkpoint.3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b.jsonl'), transcript);
  writeFileSync(join(sessions, 'claw-1.trajectory.jsonl'), transcript);

  const found = scanOpenClawSessions(home, 10, 86_400_000);
  assert.equal(found.length, 1);
  assert.equal(found[0].totals.input, 500);

  assert.equal(isOpenClawTranscriptFile('/h/.openclaw/agents/main/sessions/claw-1.jsonl'), true);
  assert.equal(isOpenClawTranscriptFile('C:\\h\\.openclaw\\agents\\main\\sessions\\claw-1.jsonl'), true);
  assert.equal(isOpenClawTranscriptFile('/h/.openclaw/agents/main/sessions/claw-1.checkpoint.3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b.jsonl'), false);
  assert.equal(isOpenClawTranscriptFile('/h/.openclaw/agents/main/sessions/claw-1.trajectory.jsonl'), false);
  // Only a real UUID marks a checkpoint; a session id may contain ".checkpoint.".
  assert.equal(isOpenClawTranscriptFile('/h/.openclaw/agents/main/sessions/my.checkpoint.notes.jsonl'), true);
});

// Event names and fields as in current GitHub Copilot CLI logs
// (~/.copilot/session-state/<id>/events.jsonl); numbers are made up.
function copilotUsageRecord(msAgo, usage) {
  return {
    type: 'session.usage_record',
    timestamp: iso(msAgo),
    data: {
      apiCallIdFromUsageId: 'same-for-every-record',
      usage: { model: 'gpt-5.3-codex', initiator: 'agent', interactionType: 'conversation-agent', maxPromptTokens: 272_000, ...usage }
    }
  };
}

test('Copilot reads per-call session.usage_record events', (t) => {
  const home = tempHome(t, 'copilot-');
  const id = '1b087d44-eb9c-41cc-9f6c-2e22795cd065';
  const dir = join(home, '.copilot', 'session-state', id);
  mkdirSync(dir, { recursive: true });
  const call1 = { inputTokens: 16_803, cacheReadTokens: 10_497, cacheWriteTokens: 6_303, outputTokens: 326, reasoningTokens: 228, duration: 3_949, timeToFirstTokenMs: 2_958.5 };
  const call2 = { inputTokens: 18_288, cacheReadTokens: 16_800, cacheWriteTokens: 1_485, outputTokens: 504, reasoningTokens: 293, duration: 3_362, timeToFirstTokenMs: 3_330.0 };
  const call3 = { inputTokens: 26_041, cacheReadTokens: 18_285, cacheWriteTokens: 7_753, outputTokens: 603, reasoningTokens: 411, duration: 5_874, timeToFirstTokenMs: 2_190.3 };
  const sum = (k) => call1[k] + call2[k] + call3[k];
  writeFileSync(join(dir, 'events.jsonl'), jsonl([
    { type: 'session.start', timestamp: iso(60_000), data: { sessionId: id, startTime: iso(60_000), selectedModel: 'gpt-5.3-codex', context: { cwd: '/proj/copilot' } } },
    { type: 'user.message', timestamp: iso(59_000), data: { content: 'Explain this file' } },
    { type: 'assistant.turn_start', timestamp: iso(58_000), data: {} },
    copilotUsageRecord(54_000, call1),
    { type: 'assistant.turn_end', timestamp: iso(54_000), data: {} },
    { type: 'user.message', timestamp: iso(40_000), data: { content: 'Now fix it' } },
    { type: 'assistant.turn_start', timestamp: iso(39_000), data: {} },
    copilotUsageRecord(35_000, call2),
    { type: 'tool.execution_complete', timestamp: iso(30_000), data: {} },
    { type: 'assistant.turn_start', timestamp: iso(30_000), data: {} },
    copilotUsageRecord(24_000, call3),
    // The shutdown summary repeats the same totals; it must not be added again.
    {
      type: 'session.shutdown',
      timestamp: iso(20_000),
      data: {
        currentModel: 'gpt-5.3-codex',
        accountingSnapshot: {},
        modelMetrics: {
          'gpt-5.3-codex': {
            requests: { count: 3 },
            usage: { inputTokens: sum('inputTokens'), cacheReadTokens: sum('cacheReadTokens'), cacheWriteTokens: sum('cacheWriteTokens'), outputTokens: sum('outputTokens'), reasoningTokens: sum('reasoningTokens') }
          }
        }
      }
    }
  ]));

  const [session] = scanCopilotSessions(home, 10, 86_400_000);
  assert.equal(session.hasMeasuredContext, undefined, 'per-call context, not an aggregate');
  assert.equal(session.turnCount, 2);
  assert.equal(session.totals.input + session.totals.cached + session.totals.cacheWrite, sum('inputTokens'));
  assert.equal(session.totals.cached, sum('cacheReadTokens'));
  assert.equal(session.totals.output, sum('outputTokens'));
  assert.equal(session.totals.reasoning, sum('reasoningTokens'));
  assert.equal(session.latestContext.input + session.latestContext.cached + session.latestContext.cacheWrite, call3.inputTokens);
  assert.equal(session.latestTurn.ttftMs, 3_330, 'first call of the latest turn');
  const turn2 = session.turns.find((turn) => turn.turnIndex === 2);
  assert.equal(turn2.entryCached, call2.cacheReadTokens);
});

test('Copilot falls back to shutdown totals when no per-call usage is logged', (t) => {
  const home = tempHome(t, 'copilot-legacy-');
  const dir = join(home, '.copilot', 'session-state', 'legacy-1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'events.jsonl'), jsonl([
    { type: 'session.start', timestamp: iso(30_000), data: { sessionId: 'legacy-1', selectedModel: 'gpt-5.3-codex' } },
    { type: 'user.message', timestamp: iso(29_000), data: { content: 'Hi' } },
    {
      type: 'session.shutdown',
      timestamp: iso(20_000),
      data: { currentModel: 'gpt-5.3-codex', modelMetrics: { 'gpt-5.3-codex': { usage: { inputTokens: 22_858, cacheReadTokens: 10_000, cacheWriteTokens: 0, outputTokens: 139, reasoningTokens: 77 } } } }
    }
  ]));
  const [session] = scanCopilotSessions(home, 10, 86_400_000);
  assert.equal(session.hasMeasuredContext, false);
  assert.equal(session.totals.input, 12_858);
  assert.equal(session.totals.cached, 10_000);
});
