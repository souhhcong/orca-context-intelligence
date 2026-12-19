import './isolate-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProviderSnapshot, listTelemetrySessions } from '../worker/telemetry.mjs';

test('builds cache, history and cost telemetry from normalized provider usage', () => {
  const session = {
    source: 'claude',
    sessionId: 'claude-session',
    model: 'claude-sonnet-4-5',
    updatedAt: 1_700_000_000_000,
    turnCount: 2,
    hasMeasuredContext: true,
    contextWindowTokens: 200_000,
    totals: { input: 500, cached: 700, cacheWrite: 100, output: 250, reasoning: 40 },
    latestContext: { input: 150, cached: 300, cacheWrite: 50, output: 100, reasoning: 20 },
    latestTurn: { input: 150, cached: 300, cacheWrite: 50, output: 100, reasoning: 40 },
    turns: [
      {
        turnIndex: 1,
        startedAt: 1_699_999_000_000,
        endedAt: 1_699_999_000_500,
        model: 'claude-sonnet-4-5',
        input: 200,
        cached: 400,
        cacheWrite: 50,
        output: 150,
        reasoning: 20,
        endContextMeasured: true
      },
      {
        turnIndex: 2,
        startedAt: 1_700_000_000_000,
        endedAt: 1_700_000_000_500,
        model: 'claude-sonnet-4-5',
        input: 150,
        cached: 300,
        cacheWrite: 50,
        output: 100,
        reasoning: 40,
        endContextMeasured: true
      }
    ],
    usageBuckets: [
      {
        date: '2023-11-14',
        model: 'claude-sonnet-4-5',
        input: 350,
        cached: 700,
        cacheWrite: 100,
        output: 250,
        reasoning: 0,
        turns: 2,
        calls: 2
      }
    ]
  };

  const snapshot = buildProviderSnapshot(session, 'claude|claude-session');
  assert.equal(snapshot.hasData, true);
  assert.equal(snapshot.currentContext, 500);
  assert.equal(snapshot.modelContextLimit, 200_000);
  assert.equal(snapshot.turnCount, 2);
  assert.equal(snapshot.cache.totalCacheRead, 700);
  assert.equal(snapshot.cache.totalOutput, 250);
  assert.equal(snapshot.cache.cachedPrefix, 300);
  assert.equal(snapshot.cache.newInput, 150);
  assert.equal(snapshot.cache.cacheWrite, 50);
  assert.deepEqual(snapshot.providerUsage, {
    inputTokens: 150,
    cachedTokens: 300,
    cacheWriteTokens: 50
  });
  assert.equal(snapshot.reasoningTokens, 40);
  assert.equal(snapshot.cache.survival.bins[7].maxMs, null);
  assert.equal(snapshot.cache.models[0].survival.bins[7].maxMs, null);
  assert.doesNotThrow(() => JSON.stringify(snapshot));
  assert.equal(snapshot.coverage.breakdown, false);
  assert.equal(snapshot.coverage.toolDetails, false);
  assert.equal(snapshot.coverage.quota, false);
  assert.equal(snapshot.cost.total, snapshot.cost.models.reduce((total, model) => total + model.cost, 0));

  const unchanged = buildProviderSnapshot(session, 'claude|claude-session', snapshot.etag);
  assert.deepEqual(unchanged, {
    conversationId: 'claude|claude-session',
    unchanged: true,
    etag: snapshot.etag
  });
});

test('attaches native account quota to a provider snapshot and its etag', () => {
  const session = {
    source: 'codex',
    sessionId: 'codex-session',
    updatedAt: 1_700_000_000_000,
    turnCount: 1,
    totals: { input: 100, cached: 0, output: 20 },
    latestContext: { input: 100, cached: 0, cacheWrite: 0 },
    latestTurn: { input: 100, cached: 0, cacheWrite: 0, output: 20 },
    turns: [{
      turnIndex: 1,
      startedAt: 1_700_000_000_000,
      model: 'gpt-5-codex',
      input: 100,
      output: 20,
      endContextMeasured: true
    }]
  };
  const accountQuota = {
    group: 'codex',
    groupName: 'Codex',
    fetchedAtMs: 1_700_000_010_000,
    fiveHour: { remainingFraction: 0.75, usedFraction: 0.25, resetTimeMs: null, source: 'native' },
    weekly: null
  };
  const snapshot = buildProviderSnapshot(session, 'codex|codex-session', '', { accountQuota });

  assert.equal(snapshot.coverage.quota, true);
  assert.deepEqual(snapshot.cost.quota, accountQuota);
  assert.ok(snapshot.etag.includes(String(accountQuota.fetchedAtMs)));
});

test('uses the active model family for the default context limit when logs omit one', () => {
  const cases = [
    { source: 'claude', model: 'claude-sonnet-4-5', expected: 200_000 },
    { source: 'gemini', model: 'gemini-2.5-pro', expected: 1_000_000 },
    { source: 'codex', model: 'gpt-5-codex', expected: 400_000 },
    { source: 'codex', model: 'gpt-4.1', expected: 1_000_000 }
  ];

  for (const { source, model, expected } of cases) {
    const snapshot = buildProviderSnapshot({
      source,
      sessionId: `${source}-${model}`,
      model,
      updatedAt: 1_700_000_000_000,
      turnCount: 1,
      latestContext: { input: 100, cached: 0, cacheWrite: 0 },
      latestTurn: { input: 100, cached: 0, cacheWrite: 0, output: 20 },
      turns: [{
        turnIndex: 1,
        startedAt: 1_700_000_000_000,
        model,
        input: 100,
        cached: 0,
        cacheWrite: 0,
        output: 20,
        endContextMeasured: true
      }]
    }, `${source}|${model}`);

    assert.equal(snapshot.modelContextLimit, expected, model);
  }
});

test('lists sessions from the requested local home without depending on the host home', (t) => {
  const homeDir = mkdtempSync(join(tmpdir(), 'orca-provider-test-'));
  const previousCopilotHome = process.env.COPILOT_HOME;
  process.env.COPILOT_HOME = '';
  t.after(() => {
    if (previousCopilotHome === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = previousCopilotHome;
    rmSync(homeDir, { recursive: true, force: true });
  });

  const result = listTelemetrySessions({ homeDir, limit: 20 });
  assert.deepEqual(result.sessions, []);
  assert.equal(result.current, '');
  assert.equal(result.hasMore, false);
});

test('charts each provider turn by its first call, numbered by the provider turn', () => {
  const start = 1_700_000_000_000;
  // Ten tool-use calls per turn on a ~100K context: the turn sums read as ~1M.
  const turns = [41, 42].map((turnIndex, i) => ({
    turnIndex,
    startedAt: start + i * 60_000,
    endedAt: start + i * 60_000 + 30_000,
    model: 'claude-sonnet-4-5',
    input: 10 * 20,
    cached: 10 * 100_000,
    cacheWrite: 10 * 500,
    output: 10 * 300,
    reasoning: 0,
    entryInput: 20,
    entryCached: 100_000 + i * 2_000,
    entryCacheWrite: 500,
    endContextTokens: 104_000 + i * 2_000
  }));
  const snapshot = buildProviderSnapshot({
    source: 'claude',
    sessionId: 'agentic',
    model: 'claude-sonnet-4-5',
    updatedAt: start + 90_000,
    turnCount: 42,
    totals: { input: 400, cached: 2_000_000, cacheWrite: 10_000, output: 6_000 },
    latestContext: { input: 20, cached: 105_000, cacheWrite: 400 },
    latestTurn: turns[1],
    turns: [...turns].reverse()
  }, 'claude|agentic');

  assert.deepEqual(snapshot.turns.map((turn) => turn.turn), [41, 42]);
  assert.deepEqual(snapshot.turns.map((turn) => turn.contextTokens), [100_520, 102_520]);
  assert.equal(snapshot.turns[0].deltaTokens, null, 'earlier turns were cut off');
  assert.equal(snapshot.turns[1].deltaTokens, 2_000);
  assert.equal(snapshot.cache.peakContext, 105_420);
  assert.equal(snapshot.cache.cachedPrefix, 105_000);
  assert.equal(snapshot.cache.newInput, 20);
  assert.equal(snapshot.cache.cacheWrite, 400);
  assert.equal(snapshot.cache.lastTurnMs, start + 90_000, 'cache clock runs from the last call');
});

test('keeps every listed Claude session parsed between scans', async (t) => {
  const { collectAllSessions } = await import('../vendor/orca-turn-metrics/src/adapters/index.ts');
  const { getClaudeCacheStats } = await import('../vendor/orca-turn-metrics/src/adapters/claude.ts');
  const homeDir = mkdtempSync(join(tmpdir(), 'orca-claude-cache-'));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  const project = join(homeDir, '.claude', 'projects', 'p');
  mkdirSync(project, { recursive: true });
  const count = 250;
  const now = Date.now();
  const files = [];
  for (let i = 0; i < count; i++) {
    const file = join(project, `session-${i}.jsonl`);
    const ts = new Date(now - (i + 1) * 60_000).toISOString();
    writeFileSync(file, [
      JSON.stringify({ type: 'user', timestamp: ts, message: { role: 'user', content: `prompt ${i}` } }),
      JSON.stringify({
        type: 'assistant',
        timestamp: ts,
        message: { id: `m${i}`, model: 'claude-sonnet-4-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, cache_read_input_tokens: 100, output_tokens: 5 } }
      })
    ].join('\n') + '\n');
    const mtime = new Date(now - (i + 1) * 60_000);
    utimesSync(file, mtime, mtime);
    files.push(file);
  }
  const config = { enabledSources: { claude: true } };
  for (const source of ['antigravity', 'codex', 'opencode', 'gemini', 'pi', 'hermes', 'dsh', 'zcode', 'copilot', 'omp', 'prime-agent', 'openclaw', 'qoder', 'kimi', 'muse', 'devin', 'jcode', 'droid', 'qwen-code']) {
    config.enabledSources[source] = false;
  }
  assert.equal(collectAllSessions(config, homeDir, count, [], 86_400_000).length, count);
  // An LRU smaller than the scan evicts every entry before it is read again.
  assert.ok(getClaudeCacheStats(files[0]), 'newest session is still cached');
  assert.ok(getClaudeCacheStats(files[count - 1]), 'oldest listed session is still cached');
});

test('knows the 1M window of Claude 4.6 and later', async () => {
  const { inferModelContextLimit } = await import('../shared/antigravity-context/parser/models.mjs');
  const cases = {
    'claude-opus-5-5': 1_000_000,
    'claude-sonnet-5-5': 1_000_000,
    'claude-haiku-5-5': 1_000_000,
    'claude-fable-5-2': 1_000_000,
    'claude-opus-4-6': 1_000_000,
    'claude-sonnet-4-6': 1_000_000,
    'us.anthropic.claude-opus-4-6-v1': 1_000_000,
    'claude-sonnet-4-5[1m]': 1_000_000,
    'claude-sonnet-4-5': 200_000,
    'claude-sonnet-4-5-20250929': 200_000,
    'claude-opus-4-20250514': 200_000,
    'claude-haiku-4-5': 200_000,
    'claude-3-5-sonnet-20241022': 200_000
  };
  for (const [model, window] of Object.entries(cases)) assert.equal(inferModelContextLimit(model), window, model);
});
