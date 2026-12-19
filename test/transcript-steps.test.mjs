// Claude Code and Codex transcripts as analyzer steps (worker/transcript-steps.mjs),
// the adapter fixes they come with, and what the snapshot gains from them.

import './isolate-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mapClaudeTool, mapCodexTool, readTranscriptSteps } from '../worker/transcript-steps.mjs';
import { buildProviderSnapshot } from '../worker/telemetry.mjs';
import { parseClaudeFile } from '../vendor/orca-turn-metrics/src/adapters/claude.ts';
import { parseCodexFile } from '../vendor/orca-turn-metrics/src/adapters/codex.ts';

const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const at = (s) => new Date(Date.UTC(2026, 11, 19, 10, 0, s)).toISOString();

function tempDir(t, name) {
  const dir = mkdtempSync(join(tmpdir(), `ci-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---- Claude Code ---------------------------------------------------------

const SESSION = '7a1b2c3d-0000-4000-8000-000000000001';
const usage = (fresh, cached, output, write = 0) => ({ input_tokens: fresh, cache_read_input_tokens: cached, cache_creation_input_tokens: write, output_tokens: output });
const assistant = (s, id, content, u, extra = {}) => ({
  type: 'assistant', uuid: `${id}-${s}`, timestamp: at(s), sessionId: SESSION,
  message: { id, role: 'assistant', model: 'claude-opus-4-8', content, usage: u }, ...extra
});
const user = (s, content, extra = {}) => ({ type: 'user', uuid: `u-${s}`, timestamp: at(s), sessionId: SESSION, message: { role: 'user', content }, ...extra });
const result = (s, id, content, extra = {}) => user(s, [{ type: 'tool_result', tool_use_id: id, content }], extra);

function claudeRows() {
  return [
    user(0, 'Fix the parser'),
    // One line per content block, all with the message's usage; a block re-logged.
    assistant(1, 'msg_1', [{ type: 'thinking', thinking: 'Let me look.' }], usage(1200, 8000, 300)),
    assistant(2, 'msg_1', [{ type: 'tool_use', id: 't_read', name: 'Read', input: { file_path: '/p/a.ts', offset: 10, limit: 20 } }], usage(1200, 8000, 300)),
    assistant(3, 'msg_1', [{ type: 'tool_use', id: 't_bash', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }], usage(1200, 8000, 300)),
    assistant(3, 'msg_1', [{ type: 'tool_use', id: 't_bash', name: 'Bash', input: { command: 'npm test', description: 'Run tests' } }], usage(1200, 8000, 300)),
    // Results may come back out of call order.
    result(4, 't_bash', 'x'.repeat(3200)),
    result(5, 't_read', 'y'.repeat(640)),
    // A subagent's own lines in the main log (older Claude Code) are not this session's.
    assistant(6, 'msg_side', [{ type: 'text', text: 'side' }], usage(10, 0, 5), { isSidechain: true }),
    assistant(7, 'msg_2', [{ type: 'tool_use', id: 't_skill', name: 'Skill', input: { skill: 'pdf' } }, { type: 'tool_use', id: 't_agent', name: 'Agent', input: { description: 'Survey the repo', subagent_type: 'Explore', prompt: 'look' } }], usage(300, 9500, 120)),
    result(8, 't_skill', 'Launching skill: pdf'),
    user(9, [{ type: 'text', text: 's'.repeat(4000) }], { isMeta: true }),
    result(10, 't_agent', [{ type: 'text', text: 'Report. agentId: a1b2c3d4e5f6a7b8c' }], { toolUseResult: { agentId: 'a1b2c3d4e5f6a7b8c', status: 'completed' } }),
    // Claude Code's own placeholder: no model call.
    { type: 'assistant', uuid: 'syn', timestamp: at(11), message: { id: 'syn', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'No response requested.' }], usage: usage(0, 0, 0) } },
    { type: 'assistant', uuid: 'err', timestamp: at(12), isApiErrorMessage: true, message: { id: 'err', model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'API Error: 529' }], usage: usage(0, 0, 0) } },
    assistant(13, 'msg_3', [{ type: 'text', text: 'Done.' }], usage(200, 10000, 400)),
    { type: 'system', subtype: 'compact_boundary', timestamp: at(20), compactMetadata: { trigger: 'auto', preTokens: 10600, postTokens: 900 } },
    user(21, 'This session is being continued. Summary: ...'.padEnd(3800, '.'), { isCompactSummary: true }),
    user(22, 'Now add tests'),
    assistant(23, 'msg_4', [{ type: 'text', text: 'Added.' }], usage(900, 10500, 200))
  ];
}

test('maps Claude Code tools to the analyzer\'s', () => {
  assert.deepEqual(mapClaudeTool('Read', { file_path: '/p/a.ts', offset: 10, limit: 20 }).args, { AbsolutePath: '/p/a.ts', StartLine: 10, EndLine: 29 });
  assert.deepEqual(mapClaudeTool('Read', { file_path: '/p/a.ts' }).args, { AbsolutePath: '/p/a.ts' });
  assert.equal(mapClaudeTool('Bash', { command: 'ls' }).name, 'run_command');
  assert.equal(mapClaudeTool('Grep', { pattern: 'x' }).name, 'grep_search');
  assert.equal(mapClaudeTool('WebFetch', { url: 'https://a' }).name, 'read_url_content');
  assert.deepEqual(mapClaudeTool('Skill', { skill: 'pdf' }).args, { AbsolutePath: 'skills/pdf/SKILL.md' });
  assert.deepEqual(mapClaudeTool('mcp__github__get_issue', {}).args, { ServerName: 'github', ToolName: 'get_issue' });
  assert.equal(mapClaudeTool('ToolSearch', { query: 'x' }).name, 'load_tool');
  // Arguments are cut short; the call's real size is kept for the analyzer.
  const write = mapClaudeTool('Write', { file_path: '/p/b.ts', content: 'z'.repeat(50_000) });
  assert.equal(write.name, 'write_file');
  assert.deepEqual(write.args, { TargetFile: '/p/b.ts' });
  assert.ok(write.json_length > 50_000);
});

test('converts a Claude Code transcript call by call', (t) => {
  const dir = tempDir(t, 'claude-steps');
  const file = join(dir, `${SESSION}.jsonl`);
  writeFileSync(file, jsonl(claudeRows()));
  const { steps, subagentLinks, autoCompacts } = readTranscriptSteps('claude', file);

  assert.deepEqual(steps.map((s) => s.type), [
    'USER_INPUT',
    'PLANNER_RESPONSE', 'TOOL_RESULT', 'TOOL_RESULT',
    'PLANNER_RESPONSE', 'TOOL_RESULT', 'TOOL_RESULT',
    'ERROR_MESSAGE',
    'PLANNER_RESPONSE',
    'CHECKPOINT',
    'USER_INPUT',
    'PLANNER_RESPONSE'
  ]);
  const [first, second, third, fourth] = steps.filter((s) => s.type === 'PLANNER_RESPONSE');
  // Cache writes count as new input; the re-logged block is one call.
  assert.deepEqual([first.input_tokens, first.cache_read_tokens, first.output_tokens], [1200, 8000, 300]);
  assert.deepEqual(first.tool_calls.map((c) => c.name), ['view_file', 'run_command']);
  assert.equal(first.thinking_length, 'Let me look.'.length);
  // Results follow the calls' order whatever order they came back in.
  assert.deepEqual([steps[2].content_length, steps[3].content_length], [640, 3200]);
  // The skill's SKILL.md (a meta message) is the Skill call's result.
  assert.equal(steps[5].content_length, 'Launching skill: pdf'.length + 4000);
  assert.deepEqual(second.tool_calls.map((c) => c.name), ['view_file', 'Agent']);
  assert.equal(third.content_length, 'Done.'.length);
  assert.equal(steps[9].content_length, 3800);
  assert.equal(fourth.cache_read_tokens, 10500);
  assert.deepEqual(autoCompacts, [{ tokens: 10600, at: at(20) }]);
  assert.deepEqual(subagentLinks, [{ role: 'Survey the repo', type: 'Explore', model: '', id: 'a1b2c3d4e5f6a7b8c', turn: 2, createdAt: at(10) }]);
});

test('reads a growing Claude Code transcript incrementally, to the same steps', (t) => {
  const dir = tempDir(t, 'claude-incremental');
  const rows = claudeRows();
  const growing = join(dir, 'growing.jsonl');
  const whole = join(dir, 'whole.jsonl');
  writeFileSync(whole, jsonl(rows));
  // Cut inside the first call's tool results, mid-line.
  const text = jsonl(rows);
  const cut = text.indexOf('"t_read"', text.indexOf('tool_result')) + 3;
  writeFileSync(growing, text.slice(0, cut));
  const partial = readTranscriptSteps('claude', growing);
  assert.equal(partial.steps.filter((s) => s.type === 'PLANNER_RESPONSE').length, 1);
  appendFileSync(growing, text.slice(cut));
  assert.deepEqual(readTranscriptSteps('claude', growing), readTranscriptSteps('claude', whole));
});

test('Claude Code placeholders are not model calls', (t) => {
  const dir = tempDir(t, 'claude-synthetic');
  const file = join(dir, `${SESSION}.jsonl`);
  writeFileSync(file, jsonl(claudeRows().slice(0, 15)));
  const session = parseClaudeFile(file, Date.now());
  // The last real call (msg_3), not the zero-usage <synthetic> ones after msg_2.
  assert.deepEqual([session.latestContext.input, session.latestContext.cached], [200, 10000]);
});

test('a Claude Code snapshot has categories, compactions, Auto where it compacted and subagents', (t) => {
  const dir = tempDir(t, 'claude-snapshot');
  const file = join(dir, `${SESSION}.jsonl`);
  writeFileSync(file, jsonl(claudeRows()));
  const children = join(dir, SESSION, 'subagents');
  mkdirSync(children, { recursive: true });
  const child = (s, id, u) => ({ ...assistant(s, id, [{ type: 'text', text: 'ok' }], u), isSidechain: true });
  writeFileSync(join(children, 'agent-a1b2c3d4e5f6a7b8c.jsonl'), jsonl([
    { ...user(0, 'look'), isSidechain: true },
    child(1, 'c_1', usage(3000, 0, 100)),
    child(2, 'c_2', usage(200, 3000, 150))
  ]));
  const session = parseClaudeFile(file, Date.now());
  assert.equal(session.filePath, file);
  const snapshot = buildProviderSnapshot(session, `claude|${SESSION}`);

  assert.deepEqual(snapshot.coverage, {
    source: 'Claude Code', breakdown: true, toolDetails: true, subagents: true,
    quota: false, quotaReason: snapshot.coverage.quotaReason, measuredContext: true
  });
  assert.equal(snapshot.compactionCount, 1);
  assert.equal(snapshot.turns.filter((turn) => !turn.isCheckpoint).length, 4, 'one point per model call');
  assert.equal(snapshot.autoCompactLimit, 10600);
  assert.equal(snapshot.autoCompactSource, 'observed');
  assert.equal(snapshot.currentContext, 11400);
  assert.ok(snapshot.breakdown.summary > 0, 'the compaction summary is in the context');
  assert.equal(snapshot.providerUsage, null);
  assert.equal(snapshot.subagents.count, 1);
  assert.equal(snapshot.subagents.found, 1);
  assert.equal(snapshot.subagents.items[0].role, 'Survey the repo');
  assert.equal(snapshot.subagents.items[0].turns, 2);
  assert.equal(snapshot.subagents.items[0].inputTokens, 3000 + 3200);
  assert.equal(snapshot.subagents.items[0].turn, 2);

  // A subagent that grows changes the etag.
  appendFileSync(join(children, 'agent-a1b2c3d4e5f6a7b8c.jsonl'), jsonl([child(3, 'c_3', usage(100, 3200, 90))]));
  assert.notEqual(buildProviderSnapshot(session, `claude|${SESSION}`, snapshot.etag).unchanged, true);
});

// ---- Codex ---------------------------------------------------------------

test('maps Codex tools to the analyzer\'s', () => {
  assert.deepEqual(mapCodexTool('shell', { command: ['cat', 'a.ts'] }).args, { CommandLine: 'cat a.ts' });
  assert.deepEqual(mapCodexTool('shell', { command: ['bash', '-lc', 'rg -n foo src'] }).args, { CommandLine: 'rg -n foo src' });
  assert.deepEqual(mapCodexTool('local_shell', { command: ['/bin/zsh', '-c', 'ls'] }).args, { CommandLine: 'ls' });
  assert.deepEqual(mapCodexTool('exec_command', { cmd: 'rg foo' }).args, { CommandLine: 'rg foo' });
  assert.deepEqual(mapCodexTool('apply_patch', {}, '*** Begin Patch\n*** Add File: src/new.py\n+x\n*** End Patch').args, { TargetFile: 'src/new.py' });
  assert.deepEqual(mapCodexTool('exec', {}, "await eval(load('r'))('cd scripts && ls')").args, { CommandLine: 'cd scripts && ls' });
  assert.deepEqual(mapCodexTool('exec', {}, 'await eval(load(""))(`git log -6`)\n').args, { CommandLine: 'git log -6' });
  assert.deepEqual(mapCodexTool('exec', {}, 'await tools.apply_patch("*** Begin Patch\\n*** Update File: a.py\\n")').args, { TargetFile: 'a.py' });
  assert.deepEqual(mapCodexTool('exec', {}, 'await tools.clock__curr_time({})').args, { ServerName: 'clock', ToolName: 'curr_time' });
  assert.deepEqual(mapCodexTool('github__get_issue', {}).args, { ServerName: 'github', ToolName: 'get_issue' });
});

const CODEX_ID = '01a2b3c4-d5e6-7f80-91a2-b3c4d5e6f799';

/** A newer Codex log: each call recorded twice, the totals parting after a compaction. */
function codexRows() {
  const u = (input, cached, output) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: output, reasoning_output_tokens: 0, cache_write_input_tokens: 0 });
  let thread = 0;
  let counted = 0;
  const call = (s, input, cached, output, { compactionCall = false } = {}) => {
    thread += input + output;
    // token_count leaves the compaction request out of its running total.
    if (!compactionCall) counted += input + output;
    return [
      { type: 'token_usage_record', timestamp: at(s), payload: { response_id: `resp_${s}`, usage: u(input, cached, output), thread_token_usage: { total_tokens: thread } } },
      ...(compactionCall ? [] : [{ type: 'event_msg', timestamp: at(s), payload: { type: 'token_count', info: { last_token_usage: u(input, cached, output), total_token_usage: { total_tokens: counted }, model_context_window: 258_400 } } }])
    ];
  };
  return [
    { type: 'session_meta', timestamp: at(0), payload: { id: CODEX_ID, cwd: '/p' } },
    { type: 'turn_context', timestamp: at(0), payload: { model: 'gpt-5.5-codex', cwd: '/p' } },
    { type: 'response_item', timestamp: at(0), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd</environment_context>' }] } },
    { type: 'response_item', timestamp: at(1), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'make the build faster' }] } },
    { type: 'event_msg', timestamp: at(1), payload: { type: 'user_message', message: 'make the build faster' } },
    { type: 'response_item', timestamp: at(2), payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Look at the build.' }] } },
    { type: 'response_item', timestamp: at(2), payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input: 'await eval(load(""))(`cat build.sh`)' } },
    ...call(3, 20_000, 0, 300),
    { type: 'response_item', timestamp: at(4), payload: { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'b'.repeat(6400) }] } },
    { type: 'response_item', timestamp: at(5), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Faster now.' }] } },
    ...call(6, 23_000, 20_000, 200),
    ...call(7, 23_500, 23_000, 900, { compactionCall: true }),
    { type: 'compacted', timestamp: at(8), payload: { message: '', replacement_history: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'h'.repeat(2000) }] }] } },
    ...call(9, 4_000, 0, 100),
    ...call(10, 4_500, 4_000, 100)
  ];
}

test('converts a Codex log: each call once, compactions, user messages', (t) => {
  const dir = tempDir(t, 'codex-steps');
  const file = join(dir, `rollout-2026-12-19T10-00-00-${CODEX_ID}.jsonl`);
  writeFileSync(file, jsonl(codexRows()));
  const { steps } = readTranscriptSteps('codex', file);
  assert.deepEqual(steps.map((s) => s.type), [
    'USER_INPUT', 'PLANNER_RESPONSE', 'TOOL_RESULT', 'PLANNER_RESPONSE', 'PLANNER_RESPONSE', 'CHECKPOINT', 'PLANNER_RESPONSE', 'PLANNER_RESPONSE'
  ]);
  assert.equal(steps[0].content, 'make the build faster', 'the injected context and the duplicate are dropped');
  const calls = steps.filter((s) => s.type === 'PLANNER_RESPONSE');
  assert.deepEqual(calls.map((c) => [c.input_tokens, c.cache_read_tokens]), [[20_000, 0], [3_000, 20_000], [500, 23_000], [4_000, 0], [500, 4_000]]);
  assert.deepEqual(calls[0].tool_calls, [{ name: 'run_command', args: { CommandLine: 'cat build.sh' }, json_length: calls[0].tool_calls[0].json_length }]);
  assert.equal(calls[0].thinking_length, 'Look at the build.'.length);
  assert.equal(steps[2].content_length, 6400);
  assert.equal(calls[1].content_length, 'Faster now.'.length);
  assert.equal(steps[5].content_length, 2000);
  assert.equal(calls[0].model, 'gpt-5.5-codex');
});

test('the Codex adapter counts each call once when the two running totals part', (t) => {
  const dir = tempDir(t, 'codex-adapter');
  const file = join(dir, `rollout-2026-12-19T10-00-00-${CODEX_ID}.jsonl`);
  writeFileSync(file, jsonl(codexRows()));
  const session = parseCodexFile(file, Date.now());
  assert.equal(session.totals.input + session.totals.cached, 20_000 + 23_000 + 23_500 + 4_000 + 4_500);
  assert.equal(session.contextWindowTokens, 258_400);
  assert.equal(session.filePath, file);
  const snapshot = buildProviderSnapshot(session, `codex|${CODEX_ID}`);
  assert.equal(snapshot.compactionCount, 1);
  assert.equal(snapshot.coverage.breakdown, true);
  assert.equal(snapshot.coverage.subagents, false);
  assert.equal(snapshot.currentContext, 4_500);
});

test('a Codex miss after a reasoning effort change is not an expiry, and hours-long cache hits count', (t) => {
  const dir = tempDir(t, 'codex-effort');
  const file = join(dir, `rollout-2026-12-19T10-00-00-${CODEX_ID}.jsonl`);
  const hour = 3_600_000;
  const start = Date.UTC(2026, 11, 19, 8, 0, 0);
  const iso = (ms) => new Date(ms).toISOString();
  const u = (input, cached) => ({ input_tokens: input, cached_input_tokens: cached, output_tokens: 200, reasoning_output_tokens: 0, cache_write_input_tokens: 0 });
  const turn = (ms, effort) => ({ type: 'turn_context', timestamp: iso(ms), payload: { model: 'gpt-5.5-codex', effort, collaboration_mode: { mode: 'default', settings: { reasoning_effort: effort } } } });
  const ask = (ms, text) => ({ type: 'response_item', timestamp: iso(ms), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  const call = (ms, input, cached) => ({ type: 'token_usage_record', timestamp: iso(ms), payload: { response_id: `resp_${ms}`, usage: u(input, cached) } });
  writeFileSync(file, jsonl([
    { type: 'session_meta', timestamp: iso(start), payload: { id: CODEX_ID, cwd: '/p' } },
    turn(start, 'medium'),
    ask(start, 'start'),
    call(start + 60_000, 30_000, 0),
    call(start + 120_000, 31_000, 30_000),
    // Four hours later, same settings: still cached.
    turn(start + 4 * hour, 'medium'),
    ask(start + 4 * hour, 'continue'),
    call(start + 4 * hour + 60_000, 32_000, 31_000),
    // Three hours later at a new effort: the prefix changed, so it misses.
    turn(start + 7 * hour, 'high'),
    ask(start + 7 * hour, 'go on'),
    call(start + 7 * hour + 60_000, 33_000, 4_000)
  ]));
  const { steps } = readTranscriptSteps('codex', file);
  assert.deepEqual(steps.filter((s) => s.type === 'PLANNER_RESPONSE').map((s) => s.model), ['gpt-5.5-codex-medium', 'gpt-5.5-codex-medium', 'gpt-5.5-codex-medium', 'gpt-5.5-codex-high']);

  const snapshot = buildProviderSnapshot(parseCodexFile(file, Date.now()), `codex|${CODEX_ID}`);
  assert.equal(snapshot.modelName, 'gpt-5.5-codex', 'the effort suffix stays internal');
  assert.equal(snapshot.cache.busts.ttlExpired + snapshot.cache.busts.likelyTtlExpired + snapshot.cache.busts.unknown, 0);
  assert.equal(snapshot.cache.busts.wastedTokens, 0);
  assert.ok(snapshot.turns.some((turn) => turn.cacheEvent === 'effort_switch'));
  assert.equal(snapshot.cache.ttl.coldCount, 0);
  assert.ok(snapshot.cache.ttl.longestWarmMs > 3.9 * hour);
  assert.ok(snapshot.cache.ttl.ttlMs >= snapshot.cache.ttl.longestWarmMs, 'the estimate is at least the pause that stayed cached');
});
