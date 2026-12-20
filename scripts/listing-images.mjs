#!/usr/bin/env node
// Renders the marketplace and README images (images/) from the real panels,
// fed made-up Claude Code, Codex and Antigravity sessions that go through the
// same parsers and snapshot code as live ones. Nothing from this machine's
// agent history is read. Run: node scripts/listing-images.mjs [--panels-only]

import '../test/isolate-env.mjs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { parseClaudeFile } from '../vendor/orca-turn-metrics/src/adapters/claude.ts';
import { parseCodexFile } from '../vendor/orca-turn-metrics/src/adapters/codex.ts';
import { readDirectTranscriptSnapshot } from '../shared/antigravity-context/parser/snapshot.mjs';
import { buildProviderSnapshot, sourceLabel } from '../worker/telemetry.mjs';
import { agentIcon } from '../worker/orca-agent-icons.mjs';
import { normalizeClaudeQuotaResponse } from '../worker/quota.mjs';
import { summarizeSessions } from '../worker/summary.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = join(root, 'images');
const panelsOnly = process.argv.includes('--panels-only');
const shotDir = panelsOnly ? join(tmpdir(), 'ci-listing-panels') : mkdtempSync(join(tmpdir(), 'ci-listing-'));
mkdirSync(shotDir, { recursive: true });

// ---- Made-up sessions --------------------------------------------------
// One per agent, each through that agent's own parser: the panels show the
// Overview on Claude Code (Opus 5.5, 1M window), History on Codex (GPT 6.3
// Astra, a compaction mid-session) and Cache on Antigravity (Gemini 4 Neon,
// pauses of many lengths).

const NOW = Date.now();
const CHARS_PER_TOKEN = 3.8;
const MINUTE = 60_000;
const jsonl = (rows) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
const text = (tokens, fill = 'x') => fill.repeat(Math.round(tokens * CHARS_PER_TOKEN));
const tokensOf = (value) => Math.ceil(String(value).length / CHARS_PER_TOKEN);

/** Shift every row's `field` so the session's last row lands `ago` ms before now. */
function endAgo(rows, field, ago) {
  const last = Math.max(...rows.map((row) => Date.parse(row[field]) || 0));
  const shift = NOW - ago - last;
  for (const row of rows) if (row[field]) row[field] = new Date(Date.parse(row[field]) + shift).toISOString();
}

// -- Claude Code --

const CLAUDE_SESSION = '3f6b2a10-8c4d-4e5f-9a1b-2c3d4e5f6a7b';
const CLAUDE_MODEL = 'claude-opus-5-5';
const CLAUDE_TITLE = 'Add per-customer rate limiting to the orders API';

function claudeSession(dir) {
  const rows = [];
  let clock = NOW - 3 * 60 * MINUTE;
  let context = 0; // tokens the next call reads
  let added = 0; // tokens added since the last call
  let n = 0;
  // A long session on a 1M window: tool results three times this script's sizes.
  const big = (tokens) => tokens * 3;
  const ts = () => new Date(clock).toISOString();
  const tick = (seconds) => { clock += seconds * 1000; };

  const userSays = (message) => {
    rows.push({ type: 'user', uuid: `u${n++}`, timestamp: ts(), sessionId: CLAUDE_SESSION, cwd: '/work/acme-api', message: { role: 'user', content: message } });
    added += tokensOf(message);
    tick(2);
  };
  // One model call: `tools` are [name, input, resultTokens, extra].
  const call = ({ thinking = 0, say = '', tools = [], output = 400, expired = false } = {}) => {
    const id = `msg_${String(n++).padStart(3, '0')}`;
    const fresh = context + added;
    const usage = expired
      ? { input_tokens: 3, cache_creation_input_tokens: fresh - 3, cache_read_input_tokens: 0, output_tokens: output }
      : { input_tokens: 3, cache_creation_input_tokens: Math.max(0, added - 3), cache_read_input_tokens: context, output_tokens: output };
    const content = [];
    if (thinking) content.push({ type: 'thinking', thinking: text(thinking, 't') });
    if (say) content.push({ type: 'text', text: say });
    const ids = tools.map((_, i) => `toolu_${id}_${i}`);
    tools.forEach(([name, input], i) => content.push({ type: 'tool_use', id: ids[i], name, input }));
    for (const block of content) {
      rows.push({ type: 'assistant', uuid: `${id}-${rows.length}`, timestamp: ts(), sessionId: CLAUDE_SESSION, message: { id, role: 'assistant', model: CLAUDE_MODEL, content: [block], usage } });
    }
    context = fresh + thinking + tokensOf(say) + tools.length * 60;
    added = 0;
    tick(6);
    tools.forEach(([, , tokens, extra], i) => {
      rows.push({
        type: 'user', uuid: `r${n++}`, timestamp: ts(), sessionId: CLAUDE_SESSION,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: ids[i], content: text(big(tokens)) }] },
        ...(extra || {})
      });
      added += big(tokens);
      tick(3);
    });
    tick(8);
  };

  // The system prompt, tools and project memory Claude Code sends first.
  added = 16_800;
  userSays('Add per-customer rate limiting to the orders API. Limits come from the plan; return 429 with Retry-After.');
  call({ thinking: 900, tools: [['Grep', { pattern: 'router\\.(get|post)', path: 'src' }, 1_400], ['Read', { file_path: '/work/acme-api/src/routes/orders.ts' }, 5_200]] });
  call({ thinking: 600, tools: [['Read', { file_path: '/work/acme-api/src/middleware/auth.ts' }, 3_100], ['Read', { file_path: '/work/acme-api/src/plans/catalog.ts' }, 4_600]] });
  call({ thinking: 700, tools: [['Agent', { description: 'Survey existing limiters', subagent_type: 'Explore', prompt: 'Find any rate limiting or throttling already in the repo and how Redis is used.' }, 600, { toolUseResult: { agentId: 'a7c1e0f4b2d9e8c6a', status: 'completed' } }]] });
  call({ thinking: 1_100, tools: [['Read', { file_path: '/work/acme-api/src/lib/redis.ts' }, 2_300], ['WebFetch', { url: 'https://datatracker.ietf.org/doc/html/rfc6585' }, 6_800]] });
  call({ thinking: 1_400, output: 2_600, tools: [['Write', { file_path: '/work/acme-api/src/middleware/rate-limit.ts', content: text(1_900, 'c') }, 20]] });
  call({ output: 900, tools: [['Edit', { file_path: '/work/acme-api/src/routes/orders.ts', old_string: 'router.post(', new_string: 'router.post(rateLimit(),' }, 20]] });
  call({ tools: [['Bash', { command: 'pnpm test -- orders', description: 'Run the orders tests' }, 14_500]] });
  call({ thinking: 1_800, output: 700, tools: [['Edit', { file_path: '/work/acme-api/src/middleware/rate-limit.ts', old_string: 'ttl', new_string: 'windowMs' }, 20]] });
  call({ tools: [['Bash', { command: 'pnpm test -- orders', description: 'Run the orders tests' }, 13_800]] });
  call({ say: 'Rate limiting is in: plans set the limit, Redis keeps the window, and the orders routes return 429 with Retry-After.', output: 520 });

  tick(7 * 60); // Away longer than the 5-minute cache.
  userSays('Also cover the webhooks routes, and add tests for the 429 path.');
  call({ expired: true, thinking: 800, tools: [['Read', { file_path: '/work/acme-api/src/routes/webhooks.ts' }, 6_100], ['Grep', { pattern: 'describe\\(', path: 'test' }, 2_200]] });
  call({ output: 1_100, tools: [['Edit', { file_path: '/work/acme-api/src/routes/webhooks.ts', old_string: 'router.post(', new_string: 'router.post(rateLimit({ scope: "webhook" }),' }, 20]] });
  call({ thinking: 1_200, output: 3_400, tools: [['Write', { file_path: '/work/acme-api/test/rate-limit.test.ts', content: text(2_600, 'c') }, 20]] });
  call({ tools: [['Bash', { command: 'pnpm test', description: 'Run the whole suite' }, 24_000]] });
  call({ thinking: 2_100, tools: [['Read', { file_path: '/work/acme-api/test/helpers/clock.ts' }, 2_900], ['Read', { file_path: '/work/acme-api/test/fixtures/plans.json' }, 8_400]] });
  call({ output: 800, tools: [['Edit', { file_path: '/work/acme-api/test/rate-limit.test.ts', old_string: 'Date.now()', new_string: 'clock.now()' }, 20]] });
  call({ tools: [['Bash', { command: 'pnpm test', description: 'Run the whole suite' }, 23_500]] });
  call({ tools: [['Bash', { command: 'pnpm lint && pnpm typecheck', description: 'Lint and typecheck' }, 6_400]] });
  call({ say: 'Webhooks are limited too, and 6 new tests cover the 429 path, Retry-After and plan upgrades.', output: 480 });

  userSays('Run the load test against staging and tell me if the limits hold.');
  call({ thinking: 900, tools: [['Bash', { command: 'k6 run load/orders.js --env TARGET=staging', description: 'Load test the orders API' }, 18_200]] });
  call({ thinking: 1_300, tools: [['Read', { file_path: '/work/acme-api/load/results/summary.json' }, 9_800]] });
  call({ say: 'The limits hold: at 3x the plan rate, 99.2% of excess requests got 429 and p95 latency stayed under 40 ms.', output: 640 });

  endAgo(rows, 'timestamp', MINUTE);
  const file = join(dir, `${CLAUDE_SESSION}.jsonl`);
  writeFileSync(file, jsonl(rows));

  // The Explore subagent's own transcript.
  const children = join(dir, CLAUDE_SESSION, 'subagents');
  mkdirSync(children, { recursive: true });
  let childContext = 0;
  const childRows = [{ type: 'user', isSidechain: true, uuid: 'c0', timestamp: new Date(NOW - 150 * MINUTE).toISOString(), message: { role: 'user', content: 'Find any rate limiting.' } }];
  [[9_000, 2_000], [2_800, 600], [4_100, 800], [1_500, 900]].forEach(([grow, output], i) => {
    childRows.push({
      type: 'assistant', isSidechain: true, uuid: `c${i + 1}`, timestamp: new Date(NOW - (150 - i) * MINUTE).toISOString(),
      message: { id: `child_${i}`, role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 3, cache_creation_input_tokens: grow, cache_read_input_tokens: childContext, output_tokens: output } }
    });
    childContext += grow;
  });
  writeFileSync(join(children, 'agent-a7c1e0f4b2d9e8c6a.jsonl'), jsonl(childRows));
  return parseClaudeFile(file, NOW);
}

// -- Codex --

const CODEX_SESSION = '019b2c3d-4e5f-7a6b-8c9d-0e1f2a3b4c5d';
const CODEX_MODEL = 'gpt-6.3-astra';
const CODEX_TITLE = 'Fix the flaky checkout test on CI';

function codexSession(dir) {
  const rows = [];
  let clock = NOW - 80 * MINUTE;
  let context = 0;
  let added = 0;
  let n = 0;
  const ts = () => new Date(clock).toISOString();
  const tick = (seconds) => { clock += seconds * 1000; };
  const item = (payload) => rows.push({ type: 'response_item', timestamp: ts(), payload });

  const userSays = (message) => {
    item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: message }] });
    rows.push({ type: 'event_msg', timestamp: ts(), payload: { type: 'user_message', message } });
    added += tokensOf(message);
    tick(2);
  };
  // `tools` are ['sh', command, resultTokens] or ['patch', path, resultTokens].
  const call = ({ reasoning = 0, say = '', tools = [], output = 300 } = {}) => {
    n += 1;
    if (reasoning) item({ type: 'reasoning', summary: [{ type: 'summary_text', text: text(reasoning, 'r') }] });
    if (say) item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: say }] });
    tools.forEach(([kind, target], i) => {
      const call_id = `call_${n}_${i}`;
      if (kind === 'sh') item({ type: 'function_call', name: 'shell', call_id, arguments: JSON.stringify({ command: ['bash', '-lc', target] }) });
      else item({ type: 'custom_tool_call', name: 'apply_patch', call_id, input: `*** Begin Patch\n*** Update File: ${target}\n@@\n-old\n+new\n*** End Patch` });
    });
    const input = context + added;
    const usage = { input_tokens: input, cached_input_tokens: context, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output };
    rows.push({ type: 'token_usage_record', timestamp: ts(), payload: { response_id: `resp_${n}`, usage } });
    rows.push({ type: 'event_msg', timestamp: ts(), payload: { type: 'token_count', info: { last_token_usage: usage, model_context_window: 258_400 } } });
    context = input + reasoning + tokensOf(say) + tools.length * 40;
    added = 0;
    tick(5);
    tools.forEach(([kind, , tokens], i) => {
      const call_id = `call_${n}_${i}`;
      item(kind === 'sh'
        ? { type: 'function_call_output', call_id, output: text(tokens) }
        : { type: 'custom_tool_call_output', call_id, output: text(tokens) });
      added += tokens;
      tick(kind === 'sh' ? 20 : 2);
    });
    tick(6);
  };

  rows.push({ type: 'session_meta', timestamp: ts(), payload: { id: CODEX_SESSION, cwd: '/work/shop-web', model_provider: 'openai' } });
  rows.push({ type: 'turn_context', timestamp: ts(), payload: { model: CODEX_MODEL, effort: 'high', cwd: '/work/shop-web' } });
  added = 11_500; // Codex's instructions and tools.
  userSays('The checkout e2e test fails about 1 in 5 runs on CI. Find out why and fix it.');
  call({ reasoning: 600, tools: [['sh', 'gh run list --workflow e2e --limit 20', 2_400]] });
  call({ reasoning: 800, tools: [['sh', 'gh run view 8812 --log-failed', 31_000]] });
  call({ reasoning: 1_200, tools: [['sh', "sed -n '1,240p' e2e/checkout.spec.ts", 6_800]] });
  call({ reasoning: 900, tools: [['sh', 'rg -n "waitForTimeout|setTimeout" e2e src/checkout', 3_900]] });
  call({ reasoning: 1_500, tools: [['sh', "sed -n '1,320p' src/checkout/PaymentStep.tsx", 9_200]] });
  call({ reasoning: 700, tools: [['sh', 'pnpm playwright test e2e/checkout.spec.ts --repeat-each 20', 42_000]] });
  call({ reasoning: 2_400, say: 'The test clicks Pay before the payment iframe reports ready, so it races the Stripe mock.', output: 900, tools: [['patch', 'e2e/checkout.spec.ts', 120]] });
  call({ reasoning: 500, tools: [['sh', 'pnpm playwright test e2e/checkout.spec.ts --repeat-each 20', 38_500]] });
  call({ reasoning: 1_800, tools: [['sh', "sed -n '1,200p' src/checkout/useStripeReady.ts", 5_600]] });
  call({ reasoning: 1_100, output: 1_200, tools: [['patch', 'src/checkout/useStripeReady.ts', 120]] });
  call({ reasoning: 400, tools: [['sh', 'pnpm playwright test e2e --repeat-each 10', 61_000]] });
  call({ say: 'Fixed: the hook now resolves only after the iframe loads, and 200 runs passed.', output: 420 });

  userSays('Nice. Can you also make the e2e job retry once and upload traces on failure?');
  call({ reasoning: 700, tools: [['sh', 'cat .github/workflows/e2e.yml', 2_900]] });
  call({ reasoning: 900, output: 700, tools: [['patch', '.github/workflows/e2e.yml', 120]] });

  // Codex compacts the conversation on its own.
  tick(20);
  rows.push({ type: 'compacted', timestamp: ts(), payload: { message: '', replacement_history: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: text(4_200, 's') }] }] } });
  context = 0;
  added = 11_500 + 4_200;
  tick(10);
  call({ reasoning: 800, tools: [['sh', 'act -j e2e --dryrun', 7_400]] });
  call({ reasoning: 700, tools: [['sh', 'gh workflow run e2e.yml --ref fix/checkout-race', 600]] });
  call({ reasoning: 500, tools: [['sh', 'gh run watch --exit-status', 18_400]] });
  call({ reasoning: 900, tools: [['sh', 'unzip -l trace-artifacts.zip && npx playwright show-trace --list trace.zip', 9_800]] });
  call({ reasoning: 1_000, tools: [['sh', 'pnpm playwright test e2e --repeat-each 5', 29_000]] });
  call({ reasoning: 600, tools: [['sh', "sed -n '1,160p' playwright.config.ts", 4_300]] });
  call({ reasoning: 600, tools: [['sh', 'git diff --stat', 1_100]] });
  call({ say: 'The e2e job now retries once and uploads traces when a test fails.', output: 380 });

  endAgo(rows, 'timestamp', 4 * MINUTE);
  const file = join(dir, `rollout-2026-12-19T10-00-00-${CODEX_SESSION}.jsonl`);
  writeFileSync(file, jsonl(rows));
  return parseCodexFile(file, NOW);
}

// -- Antigravity --

const AGY_SESSION = '7d4e1c2b-9a8f-4e6d-b5c4-3a2b1c0d9e8f';
const AGY_MODEL = 'gemini-4-neon-high';
const AGY_TITLE = 'Write the migration guide for v3';

function antigravitySession(dir) {
  const steps = [];
  let clock = NOW - 4 * 60 * MINUTE;
  let context = 0;
  let added = 0;
  const ts = () => new Date(clock).toISOString();
  const tick = (seconds) => { clock += seconds * 1000; };
  const step = (fields) => steps.push({ step_index: steps.length, created_at: ts(), status: 'DONE', ...fields });

  const userSays = (message) => {
    step({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: message });
    added += tokensOf(message);
    tick(2);
  };
  // `tools` are [name, args, resultTokens]; `cold` loses the cache.
  const call = ({ thinking = 0, say = '', tools = [], output = 300, cold = false } = {}) => {
    const total = context + added;
    step({
      type: 'PLANNER_RESPONSE', model: AGY_MODEL,
      input_tokens: cold ? total : added, cache_read_tokens: cold ? 0 : context, output_tokens: output,
      thinking: thinking ? text(thinking, 't') : undefined, content: say || undefined,
      tool_calls: tools.map(([name, args]) => ({ name, args }))
    });
    context = total + thinking + tokensOf(say) + tools.length * 50;
    added = 0;
    tick(4);
    for (const [, , tokens] of tools) {
      step({ type: 'TOOL_RESULT', content: text(tokens) });
      added += tokens;
      tick(2);
    }
  };
  const view = (path, tokens) => ['view_file', { AbsolutePath: `/work/acme-sdk/${path}` }, tokens];
  const run = (command, tokens) => ['run_command', { CommandLine: command }, tokens];
  const edit = (path) => ['replace_file_content', { TargetFile: `/work/acme-sdk/${path}` }, 40];

  added = 14_200;
  userSays('Write docs/migrating-to-v3.md: every breaking change since v2.8, with before/after code.');
  // Pauses of every length, so the cache's survival curve has shape: warm
  // up to about five minutes, then gone.
  const pauses = [20, 45, 90, 150, 30, 200, 260, 60, 380, 120, 540, 75, 240, 900, 40, 180, 420, 100, 280, 1500, 50];
  const work = [
    [view('CHANGELOG.md', 7_800)], [run('git log v2.8.0..HEAD --oneline', 3_100)], [view('src/client.ts', 9_400)],
    [view('src/auth/index.ts', 4_200)], [run('rg -n "@deprecated" src', 2_600)], [view('src/errors.ts', 3_300)],
    [edit('docs/migrating-to-v3.md')], [view('examples/node/basic.ts', 2_100)], [run('pnpm build && pnpm test', 12_500)],
    [view('src/pagination.ts', 5_900)], [edit('docs/migrating-to-v3.md')], [view('src/retry.ts', 3_800)],
    [run('pnpm typecheck', 4_400)], [view('docs/v2/configuration.md', 6_700)], [edit('docs/migrating-to-v3.md')],
    [run('pnpm docs:check', 2_900)], [view('src/webhooks/verify.ts', 3_500)], [edit('docs/migrating-to-v3.md')],
    [run('pnpm test -- docs', 6_100)], [view('docs/migrating-to-v3.md', 5_200)], [edit('docs/migrating-to-v3.md')]
  ];
  call({ thinking: 1_200, tools: work[0] });
  work.slice(1).forEach((tools, i) => {
    const pause = pauses[i];
    tick(pause);
    if (pause > 120 && i % 3 === 0) userSays('Keep going.');
    call({ thinking: 400 + (i % 4) * 300, tools, output: 250 + (i % 3) * 400, cold: pause > 300 });
  });
  tick(30);
  call({ say: 'docs/migrating-to-v3.md covers all 14 breaking changes with before/after code.', output: 520 });

  endAgo(steps, 'created_at', 2 * MINUTE);
  const brain = join(dir, '.gemini', 'antigravity-cli', 'brain', AGY_SESSION, '.system_generated', 'logs');
  mkdirSync(brain, { recursive: true });
  const file = join(brain, 'transcript_full.jsonl');
  writeFileSync(file, jsonl(steps));
  return file;
}

function demoData() {
  const dir = mkdtempSync(join(tmpdir(), 'ci-listing-session-'));
  try {
    const quota = normalizeClaudeQuotaResponse({
      five_hour: { utilization: 38, resets_at: new Date(NOW + 2.4 * 3_600_000).toISOString() },
      seven_day: { utilization: 61, resets_at: new Date(NOW + 3.2 * 86_400_000).toISOString() }
    }, NOW);
    const claude = { conversationId: `claude|${CLAUDE_SESSION}`, title: CLAUDE_TITLE };
    claude.snapshot = buildProviderSnapshot(claudeSession(dir), claude.conversationId, '', { accountQuota: quota });
    const codex = { conversationId: `codex|${CODEX_SESSION}`, title: CODEX_TITLE };
    codex.snapshot = buildProviderSnapshot(codexSession(dir), codex.conversationId);
    const antigravity = { conversationId: `antigravity|${AGY_SESSION}`, title: AGY_TITLE };
    antigravity.snapshot = { ...readDirectTranscriptSnapshot(antigravitySession(dir), { home: dir }), conversationId: antigravity.conversationId, hasData: true };
    for (const entry of [claude, codex, antigravity]) entry.snapshot.title = entry.title;

    const minutes = (m) => NOW - m * MINUTE;
    const sessions = [
      { id: claude.conversationId, title: CLAUDE_TITLE, mtimeMs: minutes(1), source: 'claude' },
      { id: antigravity.conversationId, title: AGY_TITLE, mtimeMs: minutes(2), source: 'antigravity' },
      { id: codex.conversationId, title: CODEX_TITLE, mtimeMs: minutes(4), source: 'codex' },
      { id: 'claude|demo-0003', title: 'Move invoices to the new billing service', mtimeMs: minutes(52), source: 'claude' },
      { id: 'codex|demo-0005', title: 'Profile the search endpoint', mtimeMs: minutes(26 * 60), source: 'codex' }
    ];
    const hostSession = (sessionId, title, agent, ago, messageCount, totalTokens, running = false) =>
      ({ sessionId, title, agent, updatedAt: minutes(ago), messageCount, totalTokens, running });
    const hostActivity = summarizeSessions({
      sessions: [
        hostSession(CLAUDE_SESSION, CLAUDE_TITLE, 'claude', 1, 64, 7_480_000, true),
        hostSession(AGY_SESSION, AGY_TITLE, 'antigravity', 2, 47, 4_120_000, true),
        hostSession(CODEX_SESSION, CODEX_TITLE, 'codex', 4, 38, 3_920_000, true),
        hostSession('d3', 'Move invoices to the new billing service', 'claude', 52, 112, 5_310_000),
        hostSession('d5', 'Profile the search endpoint', 'codex', 26 * 60, 51, 2_050_000),
        hostSession('d6', 'Add dark mode to the dashboard', 'claude', 30 * 60, 87, 3_640_000),
        hostSession('d7', 'Upgrade to Node 24', 'opencode', 2 * 24 * 60, 19, 410_000),
        hostSession('d8', 'Triage the Sentry errors from Friday', 'gemini', 3 * 24 * 60, 33, 1_180_000)
      ]
    });
    // Agent names and logos, as the worker adds them (logos from the Orca installed here, if any).
    const agentIds = [...new Set(hostActivity.agents.map((agent) => agent.name))];
    const activity = {
      ...hostActivity,
      agentLabels: Object.fromEntries(agentIds.map((id) => [id, sourceLabel(id)])),
      agentIcons: Object.fromEntries(agentIds.map((id) => [id, agentIcon(id)]))
    };
    const bot = (agent, folder, avgStartup, peerMedian, sessionCount, calls, share, cost, extra = {}) => ({
      key: `${agent}|/work/${folder}`, agent, folder,
      ...(agent === 'Codex' ? { source: 'codex', tag: 'CDX', color: '#34d399' } : { source: 'claude', tag: 'CC', color: '#ff8b6b' }), cwd: `/work/${folder}`, sessions: sessionCount, avgStartup,
      maxStartup: avgStartup, latestStartup: avgStartup, updatedAt: NOW, calls, resentTokens: avgStartup * calls,
      promptTokens: Math.round((avgStartup * calls) / share), share, cost, costEstimated: false,
      peerBots: 3, peerMedian, ratio: avgStartup / peerMedian, heavy: avgStartup / peerMedian >= 2, ...extra
    });
    const startup = {
      generatedAt: NOW,
      botCount: 6,
      heavyCount: 1,
      skippedSessions: 2,
      avatars: {},
      agentIcons: { claude: agentIcon('claude'), codex: agentIcon('codex') },
      bots: [
        bot('Claude Code', 'orders-api', 61_400, 20_300, 4, 412, 0.38, 4.12, { maxStartup: 63_900 }),
        bot('Claude Code', 'billing', 22_100, 20_300, 3, 288, 0.21, 1.34),
        bot('Codex', 'search', 19_800, 18_600, 2, 154, 0.17, 0.62),
        bot('Claude Code', 'dashboard', 20_300, 21_200, 2, 201, 0.19, 0.95),
        bot('Codex', 'checkout', 18_600, 19_800, 3, 176, 0.15, 0.58),
        bot('Claude Code', 'docs', 18_900, 21_200, 1, 64, 0.24, 0.31)
      ]
    };
    return { sessions, activity, startup, byTab: { overview: claude, history: codex, cache: antigravity }, claude };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- Rendering ----------------------------------------------------------

// Orca's own dark and light palettes, with a real UI font.
const FONT = '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif';
const TOKENS = {
  dark: {
    background: '#0f0f12', foreground: '#e7e7ea', card: '#18181c', 'card-foreground': '#e7e7ea',
    primary: '#8aa4ff', 'primary-foreground': '#0f0f12', secondary: '#24242a', 'secondary-foreground': '#d4d4d8',
    'muted-foreground': '#9d9da6', border: '#2c2c33', input: '#2c2c33', ring: '#8aa4ff', 'font-sans': FONT
  },
  light: {
    background: '#fbfaf8', foreground: '#1c1c20', card: '#ffffff', 'card-foreground': '#1c1c20',
    primary: '#3b5bdb', 'primary-foreground': '#ffffff', secondary: '#efede9', 'secondary-foreground': '#34322e',
    'muted-foreground': '#66625b', border: '#dfdbd3', input: '#dfdbd3', ring: '#3b5bdb', 'font-sans': FONT
  }
};

function serve() {
  const types = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const path = join(root, normalize(decodeURIComponent(url.pathname).replace(/^\/+/, '')));
    try {
      if (!path.startsWith(root) || !statSync(path).isFile()) throw new Error('not found');
    } catch {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' });
    let body = readFileSync(path);
    const scheme = url.searchParams.get('orca-theme');
    if (extname(path) === '.html' && TOKENS[scheme]) {
      const css = Object.entries(TOKENS[scheme]).map(([name, value]) => `--orca-${name}:${value}`).join(';');
      body = String(body)
        .replace(/<html([^>]*)>/, `<html$1 class="${scheme}">`)
        .replace('<head>', `<head>\n<style id="orca-design-tokens">:root{${css}}</style>`);
    }
    response.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function mockOrca(data) {
  const listeners = new Map();
  window.orca = {
    on(name, fn) {
      listeners.set(name, [...(listeners.get(name) || []), fn]);
      return { dispose() {} };
    },
    plugin: {
      async request(name, input) {
        if (name === 'context.snapshot') return data.snapshot;
        if (name === 'context.focus') return { workspaceId: '', tabId: '', sessionId: '' };
        if (name === 'activity.snapshot') return { ...data.activity, generatedAt: Date.now() };
        if (name === 'activity.startup') return data.startup;
        if (name === 'context.sessions') {
          const query = String(input?.query || '').toLowerCase();
          return { sessions: data.sessions.filter((s) => s.title.toLowerCase().includes(query)), current: data.conversationId, asOf: Date.now(), hasMore: false };
        }
        throw new Error(`Unexpected request: ${name}`);
      }
    }
  };
}

/** A screenshot down to the last visible element, so short tabs have no empty tail. */
async function shootContent(page, path) {
  const height = await page.evaluate(() => {
    let bottom = 0;
    for (const el of document.body.querySelectorAll('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.width && rect.height && getComputedStyle(el).visibility !== 'hidden') bottom = Math.max(bottom, rect.bottom + window.scrollY);
    }
    return Math.ceil(bottom + 20);
  });
  await page.screenshot({ path, fullPage: true, clip: { x: 0, y: 0, width: page.viewportSize().width, height } });
}

/** CSS px of each README preview: down to the breakdown's end on Overview. */
const PREVIEW_HEIGHT = 560;

/** Screenshots of the panels at Orca's sidebar width, saved as PNGs in shotDir. */
async function shootPanels(browser, base, data) {
  const shots = {};
  for (const theme of ['dark', 'light']) {
    const context = await browser.newContext({ viewport: { width: 440, height: 1000 }, deviceScaleFactor: 2, colorScheme: theme });
    for (const tab of ['overview', 'history', 'cache']) {
      // Each tab shows a different agent's session.
      const { conversationId, snapshot } = data.byTab[tab];
      const page = await context.newPage();
      await page.addInitScript(mockOrca, { ...data, byTab: undefined, conversationId, snapshot });
      await page.goto(`${base}/panel/index.html?orca-theme=${theme}&conversationId=${encodeURIComponent(conversationId)}`);
      await page.locator('#model-name').waitFor();
      await page.waitForTimeout(600);
      await page.locator(`#tabbtn-${tab}`).click();
      await page.waitForTimeout(500);
      const name = tab === 'overview' ? 'context' : tab;
      const path = join(shotDir, `${name}-${theme}.png`);
      await shootContent(page, path);
      shots[`${name}-${theme}`] = path;
      // The README's previews: each tab, all the same height.
      if (theme === 'dark' && !panelsOnly) {
        mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: join(outDir, `preview-${tab}.png`), clip: { x: 0, y: 0, width: 440, height: PREVIEW_HEIGHT } });
      }
      await page.close();
    }
    {
      const activity = await context.newPage();
      await activity.addInitScript(mockOrca, { ...data, byTab: undefined, ...data.byTab.overview });
      await activity.goto(`${base}/panel/activity.html?orca-theme=${theme}`);
      await activity.waitForTimeout(800);
      const path = join(shotDir, `activity-${theme}.png`);
      await shootContent(activity, path);
      shots[`activity-${theme}`] = path;
    }
    await context.close();
  }
  return shots;
}

// ---- Listing images ------------------------------------------------------

const dataUrl = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`;

const PALETTE = {
  dark: { bg: '#0b0b0e', glow: 'rgba(90, 120, 255, 0.16)', glow2: 'rgba(34, 211, 238, 0.10)', text: '#f2f2f5', muted: '#a3a3ad', accent: '#8aa4ff', frame: '#2c2c33' },
  light: { bg: '#f4f2ee', glow: 'rgba(59, 91, 219, 0.12)', glow2: 'rgba(14, 165, 233, 0.10)', text: '#18181b', muted: '#5f5b54', accent: '#3b5bdb', frame: '#dcd7cd' }
};

function page({ width, height, theme, body }) {
  const c = PALETTE[theme];
  return `<!doctype html><html><head><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; }
    body { width: ${width}px; height: ${height}px; overflow: hidden; position: relative; font-family: ${FONT};
      color: ${c.text}; background: radial-gradient(900px 600px at 85% 10%, ${c.glow}, transparent 70%),
      radial-gradient(700px 500px at 10% 100%, ${c.glow2}, transparent 70%), ${c.bg};
      -webkit-font-smoothing: antialiased; }
    .kicker { font-size: 15px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: ${c.accent}; }
    h1 { font-size: 40px; line-height: 1.12; letter-spacing: -0.02em; margin: 14px 0 16px; font-weight: 700; }
    p { font-size: 18px; line-height: 1.5; color: ${c.muted}; margin: 0 0 12px; }
    .frame { position: absolute; overflow: hidden; border-radius: 14px; border: 1px solid ${c.frame};
      box-shadow: 0 24px 60px rgba(0, 0, 0, ${theme === 'dark' ? 0.55 : 0.16}); }
    .frame img { display: block; width: 100%; }
    .frame.cut::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 64px;
      background: linear-gradient(transparent, ${theme === 'dark' ? '#0f0f12' : '#fbfaf8'}); }
  </style></head><body>${body}</body></html>`;
}

const PANEL_WIDTH = 440; // CSS px the panels were captured at, at 2x.

/** Height of a panel capture shown `width` wide. */
function shownHeight(src, width) {
  const png = readFileSync(src);
  return Math.round((png.readUInt32BE(20) / 2) * (width / PANEL_WIDTH));
}

/** A panel in a frame, as tall as its content up to `maxHeight` (cut longer ones with a fade). */
function frame(src, { left, top, width, maxHeight }) {
  const full = shownHeight(src, width);
  const height = Math.min(full, maxHeight);
  return `<div class="frame${full > maxHeight ? ' cut' : ''}" style="left:${left}px;top:${top}px;width:${width}px;height:${height}px"><img src="${dataUrl(src)}" alt=""></div>`;
}

/** Two panels side by side, the pair centred vertically in `height`. */
function framePair([a, b], { left, width, gap, height, margin }) {
  const maxHeight = height - 2 * margin;
  const tallest = Math.min(maxHeight, Math.max(shownHeight(a, width), shownHeight(b, width)));
  const top = Math.round((height - tallest) / 2);
  return frame(a, { left, top, width, maxHeight }) + frame(b, { left: left + width + gap, top, width, maxHeight });
}

async function render(browser, html, { width, height, scale, path, transparent = false }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  const tab = await context.newPage();
  await tab.setContent(html, { waitUntil: 'load' });
  await tab.screenshot({ path, omitBackground: transparent });
  await context.close();
  const kb = Math.round(statSync(path).size / 1024);
  console.log(`${path.slice(root.length)}  ${width * scale}x${height * scale}  ${kb} KB`);
  return kb;
}

async function compose(browser, shots) {
  mkdirSync(outDir, { recursive: true });

  // Icon: a context gauge, filled in the breakdown's colors.
  const arc = (from, to, color) => {
    const r = 74;
    const c = 2 * Math.PI * r;
    return `<circle cx="128" cy="128" r="${r}" fill="none" stroke="${color}" stroke-width="26"
      stroke-dasharray="${(to - from) * c - 6} ${c}" stroke-dashoffset="${-from * c}" transform="rotate(-90 128 128)"/>`;
  };
  const icon = `<!doctype html><html><head><style>html,body{margin:0;background:transparent}</style></head><body>
    <svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1c2240"/><stop offset="1" stop-color="#0c0d14"/></linearGradient></defs>
      <rect width="256" height="256" rx="56" fill="url(#g)"/>
      <circle cx="128" cy="128" r="74" fill="none" stroke="#2a2f45" stroke-width="26"/>
      ${arc(0, 0.38, '#22d3ee')}${arc(0.38, 0.58, '#5b8cff')}${arc(0.58, 0.68, '#34d399')}${arc(0.68, 0.76, '#fb923c')}
      <rect x="121" y="34" width="14" height="40" rx="7" fill="#fbbf24" transform="rotate(${0.85 * 360} 128 128)"/>
    </svg></body></html>`;
  await render(browser, icon, { width: 128, height: 128, scale: 2, path: join(outDir, 'icon.png'), transparent: true });

  // Cover, 1600x1000.
  const cover = page({
    width: 1600, height: 1000, theme: 'dark', body: `
    <div style="position:absolute;left:88px;top:50%;transform:translateY(-50%);width:600px">
      <div class="kicker">Context Intelligence</div>
      <h1 style="font-size:64px">See what fills your agent's context.</h1>
      <p style="font-size:24px">The context window by tool, the calls that filled it, cache drops and quota, for Claude Code, Codex, Gemini CLI and more. On your machine.</p>
    </div>
    ${framePair([shots['context-dark'], shots['history-dark']], { left: 736, width: 400, gap: 28, height: 1000, margin: 64 })}`
  });
  await render(browser, cover, { width: 1600, height: 1000, scale: 1, path: join(outDir, 'cover.png') });

  // Screenshots, 2560x1600.
  const screenshot = (name, theme, kicker, title, text, left, right) => render(browser, page({
    width: 1280, height: 800, theme, body: `
    <div style="position:absolute;left:48px;top:50%;transform:translateY(-50%);width:300px">
      <div class="kicker">${kicker}</div>
      <h1>${title}</h1>
      <p>${text}</p>
    </div>
    ${framePair([left, right], { left: 380, width: 428, gap: 24, height: 800, margin: 32 })}`
  }), { width: 1280, height: 800, scale: 2, path: join(outDir, `screenshot-${name}.png`) });

  await screenshot('overview', 'dark', 'Overview', 'What fills the context window',
    'The context split into system prompt, files, terminal output, thinking and more, with an alert before the agent compacts.',
    shots['context-dark'], shots['history-dark']);
  await screenshot('cache', 'dark', 'History and cache', 'The calls that cost you',
    'Each call charted, the biggest tool results, and how long the provider’s cache stays warm.',
    shots['history-dark'], shots['cache-dark']);
  await screenshot('light', 'light', 'Every agent', 'Follows the tab you focus',
    'Switch agent tabs in Orca and the panel follows. The Activity panel totals every session on your machine.',
    shots['context-light'], shots['activity-light']);
}

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
try {
  const data = demoData();
  const shots = await shootPanels(browser, base, data);
  console.log(shots);
  if (!panelsOnly) await compose(browser, shots);
} finally {
  await browser.close();
  server.close();
}
