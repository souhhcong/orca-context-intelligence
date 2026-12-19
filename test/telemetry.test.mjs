import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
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
