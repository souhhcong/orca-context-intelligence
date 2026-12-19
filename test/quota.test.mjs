import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeClaudeQuotaResponse,
  normalizeCopilotQuotaResponse,
  getQuotaCapability,
  normalizeGeminiQuotaResponse,
  normalizeKimiQuotaResponse,
  normalizeCodexQuotaResponse,
  refreshQuotaForConversation
} from '../worker/quota.mjs';

test('refreshes quota only through native account usage interfaces', async () => {
  let calls = 0;
  const refresh = async () => {
    calls += 1;
    return { groups: {} };
  };

  assert.equal(await refreshQuotaForConversation('qwen-code|session-1', refresh), null);
  assert.equal(await refreshQuotaForConversation('opencode|session-1', refresh), null);
  assert.equal(calls, 0);
  assert.deepEqual(await refreshQuotaForConversation('antigravity|session-2', refresh), { groups: {} });
  assert.equal(calls, 1);
  assert.deepEqual(await refreshQuotaForConversation('claude|session-3', refresh), { groups: {} });
  assert.equal(calls, 2);
  assert.deepEqual(await refreshQuotaForConversation('gemini|session-4', refresh), { groups: {} });
  assert.deepEqual(await refreshQuotaForConversation('copilot|session-5', refresh), { groups: {} });
  assert.deepEqual(await refreshQuotaForConversation('kimi|session-6', refresh), { groups: {} });
  assert.equal(calls, 5);

  const codexRefresh = async () => {
    calls += 1;
    return { rateLimits: { primary: { usedPercent: 25 } } };
  };
  assert.deepEqual(
    await refreshQuotaForConversation('codex|session-7', { codex: codexRefresh }),
    { rateLimits: { primary: { usedPercent: 25 } } }
  );
  assert.equal(calls, 6);
});

test('normalizes Codex quota windows from native rate-limit responses', () => {
  const quota = normalizeCodexQuotaResponse({
    rateLimitsByLimitId: {
      codex: {
        limitName: 'Codex',
        primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        secondary: { usedPercent: 12, windowDurationMins: 10_080, resetsAt: 1_800_604_800 }
      }
    }
  }, 1_700_000_000_000);

  assert.equal(quota.groupName, 'Codex');
  assert.equal(quota.fiveHour.remainingFraction, 0.63);
  assert.equal(quota.weekly.usedFraction, 0.12);
  assert.equal(quota.fiveHour.resetTimeMs, 1_800_000_000_000);
  assert.equal(quota.fiveHour.source, 'native');
});

test('normalizes Gemini CLI quota buckets', () => {
  const quota = normalizeGeminiQuotaResponse({
    buckets: [
      { modelId: 'gemini-2.5-pro', remainingFraction: 0.4, resetTime: '2027-01-01T00:00:00Z' }
    ]
  });
  assert.equal(quota.windows[0].label, 'gemini-2.5-pro');
  assert.equal(quota.windows[0].remainingFraction, 0.4);
});

test('normalizes native Claude, Copilot, and Kimi usage windows', () => {
  const claude = normalizeClaudeQuotaResponse({
    five_hour: { utilization: 30, resets_at: '2027-01-01T00:00:00Z' },
    seven_day: { utilization: 42 }
  });
  assert.equal(claude.windows[0].remainingFraction, 0.7);
  assert.equal(claude.windows[1].label, '7d');

  const copilot = normalizeCopilotQuotaResponse({
    quota_snapshots: {
      premium_interactions: { percent_remaining: 60, reset_date: '2027-01-01T00:00:00Z' }
    }
  });
  assert.equal(copilot.windows[0].remainingFraction, 0.6);
  assert.equal(copilot.windows[0].label, 'premium interactions');

  const kimi = normalizeKimiQuotaResponse({
    limits: [{
      name: '5 hour',
      detail: { used: 20, limit: 100, reset_at: '2027-01-01T00:00:00Z' }
    }]
  });
  assert.equal(kimi.windows[0].usedFraction, 0.2);
  assert.equal(kimi.windows[0].label, '5 hour');
  assert.equal(normalizeClaudeQuotaResponse({ five_hour: { utilization: null } }), null);
});

test('reports quota capability for the selected ten sources', () => {
  const sources = [
    'antigravity', 'claude', 'codex', 'gemini', 'copilot',
    'opencode', 'pi', 'qwen-code', 'kimi', 'hermes'
  ];
  assert.equal(sources.every((source) => typeof getQuotaCapability(source).native === 'boolean'), true);
  assert.equal(getQuotaCapability('codex').native, true);
  assert.equal(getQuotaCapability('gemini').native, true);
  assert.equal(getQuotaCapability('kimi').native, true);
  assert.equal(getQuotaCapability('copilot').native, true);
  assert.ok(getQuotaCapability('opencode').reason.includes('model provider'));
});
