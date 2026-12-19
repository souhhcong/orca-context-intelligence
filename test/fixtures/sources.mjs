// One small session per source, written where and how that agent writes
// it, for the all-sources suite (test/all-sources.test.mjs).
//
// Every per-call fixture logs the same three model calls:
//   turn 1: call A
//   turn 2: call B, a tool step, then call C
// so the suite can check the same numbers everywhere: totals summed once
// per call, the chart's turn 2 at its first call (B), the current context
// at the last call (C). Each format encodes them its own way (cached tokens
// inside or beside the input count, per-call or per-message records), and
// each fixture keeps the quirks that agent's logs have (re-appended
// messages, repeated usage events, tool results that are not user turns).
//
// Sources whose logs keep only session totals are marked `level: 'session'`.

import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);

export const CALLS = {
  A: { fresh: 1_200, cached: 8_000, output: 300 },
  B: { fresh: 400, cached: 9_500, output: 150 },
  C: { fresh: 250, cached: 10_100, output: 500 }
};

const context = (call) => call.fresh + call.cached;

/** What every per-call fixture must come to. */
export const EXPECTED = {
  turns: 2,
  totals: {
    input: CALLS.A.fresh + CALLS.B.fresh + CALLS.C.fresh,
    cached: CALLS.A.cached + CALLS.B.cached + CALLS.C.cached,
    output: CALLS.A.output + CALLS.B.output + CALLS.C.output
  },
  turnContexts: [context(CALLS.A), context(CALLS.B)],
  currentContext: context(CALLS.C)
};

/**
 * Sources whose transcripts the worker converts to analyzer steps (Claude
 * Code, Qoder CLI, Codex) chart every model call, like Antigravity, and
 * attribute context to tools (`category` is where the tool step lands).
 */
export const EXPECTED_PER_CALL = {
  ...EXPECTED,
  turnContexts: [context(CALLS.A), context(CALLS.B), context(CALLS.C)]
};

/** The same calls for a format with no cache counts: all input is new. */
export const EXPECTED_UNCACHED = {
  ...EXPECTED,
  totals: { input: EXPECTED.totals.input + EXPECTED.totals.cached, cached: 0, output: EXPECTED.totals.output }
};

/** Timestamps: turn 1 ten minutes ago, turn 2 five minutes ago, calls 20s apart. */
export function clock(now = Date.now()) {
  const at = {
    start: now - 11 * 60_000,
    user1: now - 10 * 60_000,
    A: now - 10 * 60_000 + 4_000,
    user2: now - 5 * 60_000,
    B: now - 5 * 60_000 + 4_000,
    tool: now - 5 * 60_000 + 10_000,
    C: now - 5 * 60_000 + 24_000,
    end: now - 5 * 60_000 + 30_000
  };
  const iso = Object.fromEntries(Object.entries(at).map(([k, v]) => [k, new Date(v).toISOString()]));
  return { at, iso };
}

function file(path, text, mtimeMs) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (mtimeMs) utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
  return path;
}

const jsonl = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;

function sqlite(path, build) {
  const { DatabaseSync } = require('node:sqlite');
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    build(db);
  } finally {
    db.close();
  }
}

// ---- Anthropic-style transcripts (Claude Code, Qoder CLI) ----------------

function claudeRecords(sessionId, { iso }, model = 'claude-sonnet-4-5') {
  const usage = (c) => ({ input_tokens: c.fresh, cache_read_input_tokens: c.cached, cache_creation_input_tokens: 0, output_tokens: c.output });
  const assistant = (id, ts, call, content) => ({
    type: 'assistant', sessionId, timestamp: ts, cwd: '/proj/demo',
    message: { id, type: 'message', role: 'assistant', model, content, usage: usage(call) }
  });
  return [
    { type: 'user', sessionId, timestamp: iso.user1, cwd: '/proj/demo', message: { role: 'user', content: 'Fix the parser' } },
    // Claude Code writes one line per content block, each with the message's usage.
    assistant('msg_A', iso.A, CALLS.A, [{ type: 'thinking', thinking: '' }]),
    assistant('msg_A', iso.A, CALLS.A, [{ type: 'text', text: 'Done.' }]),
    { type: 'user', sessionId, timestamp: iso.user2, cwd: '/proj/demo', message: { role: 'user', content: 'Now add tests' } },
    assistant('msg_B', iso.B, CALLS.B, [{ type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: 'a.ts' } }]),
    // A tool result is a user record, not a user turn.
    { type: 'user', sessionId, timestamp: iso.tool, cwd: '/proj/demo', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'export {}' }] } },
    assistant('msg_C', iso.C, CALLS.C, [{ type: 'text', text: 'Added.' }])
  ];
}

// ---- pi-family transcripts (pi, OMP, Prime Agent, OpenClaw) --------------

function piRecords(sessionId, { iso, at }) {
  const assistant = (ts, ms, call, content) => ({
    type: 'message', timestamp: ts,
    message: {
      role: 'assistant', model: 'claude-sonnet-4-5', provider: 'anthropic', timestamp: ms, content,
      usage: { input: call.fresh, cacheRead: call.cached, cacheWrite: 0, output: call.output, totalTokens: context(call) + call.output }
    }
  });
  return [
    { type: 'session', version: 3, id: sessionId, timestamp: iso.start, cwd: '/proj/demo' },
    { type: 'message', timestamp: iso.user1, message: { role: 'user', content: 'Fix the parser', timestamp: at.user1 } },
    assistant(iso.A, at.A, CALLS.A, [{ type: 'text', text: 'Done.' }]),
    { type: 'message', timestamp: iso.user2, message: { role: 'user', content: 'Now add tests', timestamp: at.user2 } },
    assistant(iso.B, at.B, CALLS.B, [{ type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'a.ts' } }]),
    { type: 'message', timestamp: iso.tool, message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'read', content: [{ type: 'text', text: 'export {}' }], timestamp: at.tool } },
    assistant(iso.C, at.C, CALLS.C, [{ type: 'text', text: 'Added.' }])
  ];
}

export const FIXTURES = [
  {
    source: 'claude',
    model: 'claude-sonnet-4-5',
    expected: { ...EXPECTED_PER_CALL, category: 'files' },
    write(home, t) {
      const id = '6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f';
      file(join(home, '.claude', 'projects', '-proj-demo', `${id}.jsonl`), jsonl(claudeRecords(id, t)), t.at.end);
      return id;
    }
  },
  {
    source: 'qoder',
    model: 'claude-sonnet-4-5',
    expected: { ...EXPECTED_PER_CALL, category: 'files' },
    write(home, t) {
      const id = 'qoder-0001';
      const records = [{ type: 'workspace-directories', directories: ['/proj/demo'], timestamp: t.iso.start }, ...claudeRecords(id, t)];
      file(join(home, '.qoder', 'projects', 'p1', `${id}.jsonl`), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'codex',
    model: 'gpt-5-codex',
    expected: { ...EXPECTED_PER_CALL, category: 'terminal' },
    write(home, t) {
      const id = '01a2b3c4-d5e6-7f80-91a2-b3c4d5e6f708';
      let total = 0;
      // Codex's input_tokens include the cached ones; total_token_usage runs on.
      const tokenCount = (ts, call) => {
        total += context(call) + call.output;
        return {
          type: 'event_msg', timestamp: ts,
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: { input_tokens: context(call), cached_input_tokens: call.cached, output_tokens: call.output, reasoning_output_tokens: 0, total_tokens: context(call) + call.output },
              total_token_usage: { total_tokens: total },
              model_context_window: 272_000
            }
          }
        };
      };
      const lastC = tokenCount(t.iso.C, CALLS.C);
      const records = [
        { type: 'session_meta', timestamp: t.iso.start, payload: { id, cwd: '/proj/demo', originator: 'codex_cli_rs' } },
        { type: 'turn_context', timestamp: t.iso.user1, payload: { model: 'gpt-5-codex', cwd: '/proj/demo' } },
        { type: 'event_msg', timestamp: t.iso.user1, payload: { type: 'user_message', message: 'Fix the parser' } },
        tokenCount(t.iso.A, CALLS.A),
        { type: 'turn_context', timestamp: t.iso.user2, payload: { model: 'gpt-5-codex', cwd: '/proj/demo' } },
        { type: 'event_msg', timestamp: t.iso.user2, payload: { type: 'user_message', message: 'Now add tests' } },
        { type: 'response_item', timestamp: t.iso.B, payload: { type: 'function_call', name: 'shell', call_id: 'call_1', arguments: JSON.stringify({ command: ['cat', 'a.ts'] }) } },
        tokenCount(t.iso.B, CALLS.B),
        { type: 'response_item', timestamp: t.iso.tool, payload: { type: 'function_call_output', call_id: 'call_1', output: 'export {}' } },
        lastC,
        // Codex repeats the last token_count (e.g. when rate limits update).
        { ...lastC, timestamp: t.iso.end }
      ];
      file(join(home, '.codex', 'sessions', '2026', '12', '19', `rollout-2026-12-19T10-00-00-${id}.jsonl`), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'opencode',
    model: 'claude-sonnet-4-5',
    write(home, t) {
      const id = 'ses_fixture0001';
      sqlite(join(home, '.local', 'share', 'opencode', 'opencode.db'), (db) => {
        // The current tables (session_v2 / session_message), trimmed to the
        // columns the adapter reads.
        db.exec(`
          CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT NOT NULL, title TEXT, model TEXT,
            time_created INTEGER, time_updated INTEGER, time_busy INTEGER, time_idle INTEGER);
          CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL,
            time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
        `);
        db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
          id, '/proj/demo', 'Fix the parser', JSON.stringify({ id: 'claude-sonnet-4-5', providerID: 'anthropic' }),
          t.at.start, t.at.end, t.at.user2, t.at.end
        );
        const msg = db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)');
        let seq = 0;
        const user = (mid, at, text) => msg.run(mid, id, 'user', ++seq, at, at, JSON.stringify({ text, time: { created: at } }));
        const assistant = (mid, at, call) => msg.run(mid, id, 'assistant', ++seq, at, at + 3_000, JSON.stringify({
          agent: 'build', model: { id: 'claude-sonnet-4-5', providerID: 'anthropic' }, content: [],
          tokens: { input: call.fresh, output: call.output, reasoning: 0, cache: { read: call.cached, write: 0 } },
          time: { created: at, firstToken: at + 800, completed: at + 3_000 }
        }));
        user('m1', t.at.user1, 'Fix the parser');
        assistant('m2', t.at.A - 3_000, CALLS.A);
        user('m3', t.at.user2, 'Now add tests');
        assistant('m4', t.at.B - 3_000, CALLS.B);
        assistant('m5', t.at.C - 3_000, CALLS.C);
      });
      return id;
    }
  },
  {
    source: 'gemini',
    model: 'gemini-2.5-pro',
    write(home, t) {
      const id = 'gem-fixture-0001';
      // Gemini CLI's input count includes the cached tokens; each change to
      // a message appends the whole message again under its id.
      const tokens = (c) => ({ input: context(c), output: c.output, cached: c.cached, thoughts: 0, tool: 0, total: context(c) + c.output });
      const reply = (mid, ts, call, extra = {}) => ({ id: mid, timestamp: ts, type: 'gemini', content: '', model: 'gemini-2.5-pro', tokens: tokens(call), ...extra });
      const call = { id: 'call-1', name: 'read_file', args: { path: 'a.ts' } };
      const records = [
        { sessionId: id, projectHash: 'proj-hash', startTime: t.iso.start, lastUpdated: t.iso.start, kind: 'main' },
        { id: 'u1', timestamp: t.iso.user1, type: 'user', content: [{ text: 'Fix the parser' }] },
        { id: 'g1', timestamp: t.iso.A, type: 'gemini', content: '', model: 'gemini-2.5-pro' },
        reply('g1', t.iso.A, CALLS.A),
        reply('g1', t.iso.A, CALLS.A, { content: 'Done.' }),
        { id: 'u2', timestamp: t.iso.user2, type: 'user', content: [{ text: 'Now add tests' }] },
        reply('g2', t.iso.B, CALLS.B, { toolCalls: [{ ...call, status: 'executing' }] }),
        reply('g2', t.iso.B, CALLS.B, { toolCalls: [{ ...call, status: 'success', result: [] }] }),
        reply('g3', t.iso.C, CALLS.C, { content: 'Added.' }),
        { $set: { lastUpdated: t.iso.end } }
      ];
      file(join(home, '.gemini', 'tmp', 'proj-hash', 'chats', 'session-2026-12-19T10-00-gemfixtu.jsonl'), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'qwen-code',
    model: 'qwen3-coder-plus',
    write(home, t) {
      const id = 'qwen-fixture-0001';
      const base = { sessionId: id, cwd: '/proj/demo', version: '0.1.0' };
      const usage = (c) => ({ promptTokenCount: context(c), cachedContentTokenCount: c.cached, candidatesTokenCount: c.output, thoughtsTokenCount: 0, totalTokenCount: context(c) + c.output });
      const records = [
        { ...base, uuid: 'q1', parentUuid: null, type: 'user', timestamp: t.iso.user1, message: { role: 'user', parts: [{ text: 'Fix the parser' }] } },
        { ...base, uuid: 'q2', parentUuid: 'q1', type: 'assistant', timestamp: t.iso.A, model: 'qwen3-coder-plus', message: { role: 'model', parts: [{ text: 'Done.' }] }, usageMetadata: usage(CALLS.A) },
        { ...base, uuid: 'q3', parentUuid: 'q2', type: 'user', timestamp: t.iso.user2, message: { role: 'user', parts: [{ text: 'Now add tests' }] } },
        { ...base, uuid: 'q4', parentUuid: 'q3', type: 'assistant', timestamp: t.iso.B, model: 'qwen3-coder-plus', message: { role: 'model', parts: [{ functionCall: { name: 'read_file', args: {} } }] }, usageMetadata: usage(CALLS.B) },
        { ...base, uuid: 'q5', parentUuid: 'q4', type: 'tool_result', timestamp: t.iso.tool, message: { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: {} } }] } },
        { ...base, uuid: 'q6', parentUuid: 'q5', type: 'assistant', timestamp: t.iso.C, model: 'qwen3-coder-plus', message: { role: 'model', parts: [{ text: 'Added.' }] }, usageMetadata: usage(CALLS.C) }
      ];
      file(join(home, '.qwen', 'projects', '-proj-demo', 'chats', `${id}.jsonl`), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'pi',
    model: 'claude-sonnet-4-5',
    write(home, t) {
      const uuid = '0193f0aa-1111-7222-8333-944455556666';
      const stem = `2026-12-19T10-00-00-000Z_${uuid}`;
      file(join(home, '.pi', 'agent', 'sessions', '--proj-demo--', `${stem}.jsonl`), jsonl(piRecords(uuid, t)), t.at.end);
      // pi sessions go by their file name; the header's uuid is an alias.
      return stem;
    }
  },
  {
    source: 'omp',
    model: 'claude-sonnet-4-5',
    write(home, t) {
      const id = 'omp-fixture-0001';
      file(join(home, '.omp', 'agent', 'sessions', '--proj-demo--', `${id}.jsonl`), jsonl(piRecords(id, t)), t.at.end);
      return id;
    }
  },
  {
    source: 'prime-agent',
    model: 'claude-sonnet-4-5',
    write(home, t) {
      const id = 'prime-fixture-0001';
      file(join(home, '.prime', 'agent', 'sessions', '--proj-demo--', `${id}.jsonl`), jsonl(piRecords(id, t)), t.at.end);
      return id;
    }
  },
  {
    source: 'openclaw',
    model: 'claude-sonnet-4-5',
    write(home, t) {
      const id = 'claw-fixture-0001';
      const dir = join(home, '.openclaw', 'agents', 'default', 'sessions');
      file(join(dir, `${id}.jsonl`), jsonl(piRecords(id, t)), t.at.end);
      // Siblings OpenClaw keeps beside a session, which are not sessions.
      file(join(dir, `${id}.checkpoint.0b1c2d3e-4f50-4612-8734-95a6b7c8d9e0.jsonl`), jsonl(piRecords(id, t)), t.at.end);
      file(join(dir, `${id}.trajectory.jsonl`), jsonl([{ type: 'step', ts: t.iso.A }]), t.at.end);
      return id;
    }
  },
  {
    source: 'copilot',
    model: 'gpt-5.3-codex',
    write(home, t) {
      const id = '1b087d44-eb9c-41cc-9f6c-2e22795cd065';
      // Copilot's inputTokens include cache reads and writes.
      const usage = (ts, c) => ({
        type: 'session.usage_record', timestamp: ts,
        data: { apiCallIdFromUsageId: 'same-for-every-record', usage: { model: 'gpt-5.3-codex', inputTokens: context(c), cacheReadTokens: c.cached, cacheWriteTokens: 0, outputTokens: c.output, reasoningTokens: 0, duration: 3_000, timeToFirstTokenMs: 900 } }
      });
      const total = (k) => Object.values(CALLS).reduce((sum, c) => sum + c[k], 0);
      const records = [
        { type: 'session.start', timestamp: t.iso.start, data: { sessionId: id, startTime: t.iso.start, selectedModel: 'gpt-5.3-codex', context: { cwd: '/proj/demo' } } },
        { type: 'user.message', timestamp: t.iso.user1, data: { content: 'Fix the parser' } },
        { type: 'assistant.turn_start', timestamp: t.iso.user1, data: {} },
        usage(t.iso.A, CALLS.A),
        { type: 'assistant.turn_end', timestamp: t.iso.A, data: {} },
        { type: 'user.message', timestamp: t.iso.user2, data: { content: 'Now add tests' } },
        { type: 'assistant.turn_start', timestamp: t.iso.user2, data: {} },
        usage(t.iso.B, CALLS.B),
        { type: 'tool.execution_complete', timestamp: t.iso.tool, data: { toolCallId: 'call_1', success: true } },
        usage(t.iso.C, CALLS.C),
        { type: 'assistant.turn_end', timestamp: t.iso.C, data: {} },
        // The shutdown totals repeat the calls; they must not be added again.
        {
          type: 'session.shutdown', timestamp: t.iso.end,
          data: { currentModel: 'gpt-5.3-codex', modelMetrics: { 'gpt-5.3-codex': { usage: { inputTokens: total('fresh') + total('cached'), cacheReadTokens: total('cached'), cacheWriteTokens: 0, outputTokens: total('output'), reasoningTokens: 0 } } } }
        }
      ];
      file(join(home, '.copilot', 'session-state', id, 'events.jsonl'), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'kimi',
    model: 'kimi-k2.5',
    write(home, t) {
      const id = 'session_kimi0001';
      const root = join(home, '.kimi-code', 'sessions');
      const dir = join(root, 'projhash', id);
      file(join(root, 'session_index.jsonl'), jsonl([{ sessionId: id, workDir: '/proj/demo' }]));
      file(join(dir, 'state.json'), JSON.stringify({ title: 'Fix the parser', createdAt: t.at.start, updatedAt: t.at.end, agents: { main: { type: 'main', parentAgentId: null } } }));
      const call = (ms, c) => ({ type: 'usage.record', usageScope: 'call', model: 'kimi-k2.5', timestamp: ms, usage: { inputOther: c.fresh, inputCacheRead: c.cached, inputCacheCreation: 0, output: c.output } });
      const sum = (k) => Object.values(CALLS).reduce((s, c) => s + c[k], 0);
      const records = [
        { type: 'config.update', modelAlias: 'kimi-k2.5', timestamp: t.at.start },
        { type: 'context.append_message', timestamp: t.at.user1, message: { role: 'user', content: 'Fix the parser' } },
        call(t.at.A, CALLS.A),
        { type: 'context.append_message', timestamp: t.at.user2, message: { role: 'user', content: 'Now add tests' } },
        call(t.at.B, CALLS.B),
        { type: 'context.append_message', timestamp: t.at.tool, message: { role: 'tool', content: 'export {}' } },
        call(t.at.C, CALLS.C),
        // The session-scope summary repeats the calls.
        { type: 'usage.record', usageScope: 'session', model: 'kimi-k2.5', timestamp: t.at.end, usage: { inputOther: sum('fresh'), inputCacheRead: sum('cached'), inputCacheCreation: 0, output: sum('output') } }
      ];
      file(join(dir, 'agents', 'main', 'wire.jsonl'), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'muse',
    model: 'claude-sonnet-5-5',
    expected: EXPECTED_UNCACHED,
    write(home, t) {
      const id = 'muse-fixture-0001';
      const us = (ms) => ms * 1000;
      // Muse's records seen so far carry input and output only.
      const completed = (ms, c) => ({ payload_type: 'runtime.session', recorded_at: us(ms), payload: { event: { kind: 'model_completed', model: 'claude-sonnet-5-5', usage: { input_tokens: context(c), output_tokens: c.output } } } });
      const intent = (ms, text) => ({ payload_type: 'runtime.user_intent.accepted', recorded_at: us(ms), payload: { refill_blocks: [{ type: 'text', text }] } });
      const records = [
        { payload_type: 'runtime.session.metadata', recorded_at: us(t.at.start), payload: { record: { workspace_root: '/proj/demo' } } },
        { payload_type: 'run.model.configured', recorded_at: us(t.at.start), payload: { record: { model_id: 'claude-sonnet-5-5' } } },
        intent(t.at.user1, 'Fix the parser'),
        completed(t.at.A, CALLS.A),
        intent(t.at.user2, 'Now add tests'),
        completed(t.at.B, CALLS.B),
        completed(t.at.C, CALLS.C)
      ];
      file(join(home, '.local', 'share', 'muse', 'sessions', '2026', '12', '19', id, 'session.jsonl'), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'devin',
    model: 'gpt-5.4',
    write(home, t) {
      const id = 'devin-fixture-0001';
      // Devin's prompt_tokens include the cached ones.
      const agent = (ts, c) => ({ source: 'agent', timestamp: ts, metadata: { metrics: { prompt_tokens: context(c), cache_read_tokens: c.cached, completion_tokens: c.output } } });
      const transcript = {
        session_id: id,
        working_directory: '/proj/demo',
        agent: { model_name: 'gpt-5.4' },
        steps: [
          { source: 'user', timestamp: t.iso.user1, message: 'Fix the parser' },
          agent(t.iso.A, CALLS.A),
          { source: 'user', timestamp: t.iso.user2, message: 'Now add tests' },
          agent(t.iso.B, CALLS.B),
          { source: 'tool', timestamp: t.iso.tool, message: 'export {}' },
          agent(t.iso.C, CALLS.C)
        ]
      };
      file(join(home, ...(process.platform === 'win32' ? ['AppData', 'Roaming'] : ['.local', 'share']), 'devin', 'cli', 'transcripts', `${id}.json`), JSON.stringify(transcript), t.at.end);
      return id;
    }
  },
  {
    source: 'jcode',
    model: 'claude-opus-4-6',
    write(home, t) {
      const id = 'jc-fixture-0001';
      const assistant = (ts, c, content) => ({ role: 'assistant', timestamp: ts, content, token_usage: { input_tokens: c.fresh, cache_read_input_tokens: c.cached, output_tokens: c.output } });
      const session = {
        id, title: 'Fix the parser', working_dir: '/proj/demo', model: 'claude-opus-4-6', created_at: t.iso.start, updated_at: t.iso.end,
        messages: [
          { role: 'user', timestamp: t.iso.user1, content: 'Fix the parser' },
          assistant(t.iso.A, CALLS.A, 'Done.'),
          { role: 'user', timestamp: t.iso.user2, content: 'Now add tests' },
          assistant(t.iso.B, CALLS.B, ''),
          { role: 'tool', timestamp: t.iso.tool, content: 'export {}' },
          assistant(t.iso.C, CALLS.C, 'Added.')
        ]
      };
      file(join(home, '.jcode', 'sessions', `session_${id}.json`), JSON.stringify(session), t.at.end);
      return id;
    }
  },
  {
    source: 'dsh',
    model: 'deepseek-flash',
    write(home, t) {
      const id = 'b2666000-ed9e-4cb4-bf82-54da4536419a';
      let seq = 0;
      const ev = (type, ms, data) => ({ type, seq: ++seq, time: ms, data });
      // DSH logs uncached inputTokens beside the cache counts.
      const reply = (ms, turn, step, c) => ev('assistant/message', ms, {
        turn, step,
        message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-flash' } },
        usage: { inputTokens: c.fresh, outputTokens: c.output, cacheReadTokens: c.cached, cacheWriteTokens: 0, totalTokens: context(c) + c.output }
      });
      const records = [
        { type: 'session', version: 4, id, createdAt: t.at.start, cwd: '/proj/demo', isSeeded: false, delegationDepth: 0 },
        ev('model/selection', t.at.start, { provider: 'deepseek-official', model: 'deepseek-flash' }),
        ev('turn/start', t.at.user1, { turn: 1 }),
        ev('user/message', t.at.user1, { content: [{ type: 'text', text: 'Fix the parser' }], source: { kind: 'user' } }),
        reply(t.at.A, 1, 1, CALLS.A),
        ev('turn/end', t.at.A + 100, { turn: 1 }),
        ev('turn/start', t.at.user2, { turn: 2 }),
        ev('user/message', t.at.user2, { content: [{ type: 'text', text: 'Now add tests' }], source: { kind: 'user' } }),
        reply(t.at.B, 2, 1, CALLS.B),
        reply(t.at.C, 2, 2, CALLS.C),
        ev('turn/end', t.at.end, { turn: 2 })
      ];
      file(join(home, '.dsh', 'sessions', '--proj-demo--', id, 'session.jsonl'), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'zcode',
    model: 'deepseek-v4.1-flash',
    write(home, t) {
      const id = 'sess_zcode_0001';
      sqlite(join(home, '.zcode', 'cli', 'db', 'db.sqlite'), (db) => {
        db.exec(`
          CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INT, time_updated INT, time_deleted INT, parent_id TEXT);
          CREATE TABLE model_usage (
            id TEXT PRIMARY KEY, session_id TEXT, turn_id TEXT, provider_id TEXT, model_id TEXT, status TEXT,
            started_at INT, first_token_at INT, completed_at INT, duration_ms INT, time_to_first_token_ms INT,
            input_tokens INT, output_tokens INT, reasoning_tokens INT,
            cache_creation_input_tokens INT, cache_read_input_tokens INT, computed_total_tokens INT
          );
        `);
        db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, NULL, NULL)').run(id, '/proj/demo', 'Fix the parser', t.at.start, t.at.end);
        const row = db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        // ZCode's input_tokens include the cached ones.
        const call = (rid, turn, ms, c) => row.run(rid, id, turn, 'deepseek-official', 'deepseek-v4.1-flash', 'completed',
          ms - 3_000, ms - 2_000, ms, 3_000, 1_000, context(c), c.output, 0, 0, c.cached, context(c) + c.output);
        call('u1', 'turn_1', t.at.A, CALLS.A);
        call('u2', 'turn_2', t.at.B, CALLS.B);
        call('u3', 'turn_2', t.at.C, CALLS.C);
      });
      return id;
    }
  },
  {
    source: 'antigravity',
    model: 'gemini-3-pro',
    // Antigravity's own parser charts every model call (each planner step),
    // where the other sources chart user turns.
    expected: { ...EXPECTED, chartTurns: 3, turnContexts: [context(CALLS.A), context(CALLS.B), context(CALLS.C)] },
    write(home, t) {
      const id = '0ee62e28-a5fb-4c0e-9880-13e8f0a1b2c3';
      const plan = (step, ts, c) => ({ type: 'PLANNER_RESPONSE', status: 'DONE', step_index: step, created_at: ts, model: 'gemini-3-pro', input_tokens: c.fresh, cache_read_tokens: c.cached, output_tokens: c.output });
      const records = [
        { type: 'USER_INPUT', status: 'DONE', step_index: 1, created_at: t.iso.user1, content: '<USER_REQUEST>Fix the parser</USER_REQUEST>' },
        plan(2, t.iso.A, CALLS.A),
        { type: 'USER_INPUT', status: 'DONE', step_index: 3, created_at: t.iso.user2, content: '<USER_REQUEST>Now add tests</USER_REQUEST>' },
        plan(4, t.iso.B, CALLS.B),
        { type: 'VIEW_FILE', status: 'DONE', step_index: 5, created_at: t.iso.tool, content: 'export {}' },
        plan(6, t.iso.C, CALLS.C)
      ];
      file(join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'), jsonl(records), t.at.end);
      return id;
    }
  },
  {
    source: 'hermes',
    model: 'claude-sonnet-4-5',
    level: 'session',
    write(home, t) {
      const id = '20261219_100000_fixture';
      const sec = (ms) => ms / 1000;
      const sum = (k) => Object.values(CALLS).reduce((s, c) => s + c[k], 0);
      sqlite(join(home, '.hermes', 'state.db'), (db) => {
        db.exec(`
          CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, model TEXT, cwd TEXT, started_at REAL, ended_at REAL,
            message_count INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER);
          CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
            content TEXT, timestamp REAL, ttft_ms REAL DEFAULT 0, duration_ms REAL DEFAULT 0);
        `);
        db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
          id, 'Fix the parser', 'claude-sonnet-4-5', '/proj/demo', sec(t.at.start), sec(t.at.end), 5, sum('fresh'), sum('output'), sum('cached')
        );
        const msg = db.prepare('INSERT INTO messages (session_id, role, content, timestamp, ttft_ms, duration_ms) VALUES (?, ?, ?, ?, ?, ?)');
        msg.run(id, 'user', 'Fix the parser', sec(t.at.user1), 0, 0);
        msg.run(id, 'assistant', 'Done.', sec(t.at.A), 800, 3_000);
        msg.run(id, 'user', 'Now add tests', sec(t.at.user2), 0, 0);
        msg.run(id, 'tool', 'export {}', sec(t.at.tool), 0, 0);
        msg.run(id, 'assistant', 'Added.', sec(t.at.C), 800, 3_000);
      });
      return id;
    }
  },
  {
    source: 'droid',
    model: 'claude-sonnet-4-5',
    level: 'session',
    write(home, t) {
      const id = 'droid-fixture-0001';
      const sum = (k) => Object.values(CALLS).reduce((s, c) => s + c[k], 0);
      file(join(home, '.factory', 'sessions', `${id}.jsonl`), jsonl([
        { type: 'session_start', id, cwd: '/proj/demo', timestamp: t.iso.start },
        { type: 'message', role: 'user', text: 'Fix the parser', timestamp: t.iso.user1 },
        { type: 'message', role: 'user', text: 'Now add tests', timestamp: t.iso.user2 }
      ]), t.at.end);
      // Droid keeps only running totals, in the settings file beside it.
      file(join(home, '.factory', 'sessions', `${id}.settings.json`), JSON.stringify({
        model: 'claude-sonnet-4-5',
        tokenUsage: { inputTokens: sum('fresh'), cacheReadTokens: sum('cached'), cacheCreationTokens: 0, outputTokens: sum('output') }
      }), t.at.end);
      return id;
    }
  }
];

/** Environment variables that point adapters at other directories. */
export const SOURCE_ENV = [
  'ANTIGRAVITY_EXECUTABLE_DATA_DIR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'COPILOT_HOME', 'DEVIN_HOME',
  'DSH_HOME', 'DSH_SESSIONS_DIR', 'HERMES_HOME', 'JCODE_HOME', 'KIMI_CODE_HOME', 'MUSE_SESSIONS_DIR',
  'OMP_CODING_AGENT_DIR', 'OPENCLAW_STATE_DIR', 'OPENCODE_DB', 'PI_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR', 'PRIME_AGENT_CODING_AGENT_SESSION_DIR', 'PRIME_AGENT_SESSION_DIR',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'ZCODE_DB_PATH',
  // Windows' data folder: adapters fall back to <home>\\AppData\\Roaming without it.
  'APPDATA'
];
