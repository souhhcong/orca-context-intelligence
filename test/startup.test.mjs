import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionStartup, summarizeStartup } from '../worker/startup.mjs';

const PRICING = { 'test-model': { input: 3, cachedInput: 0.3, output: 15 } };

function session({ source = 'claude', cwd = '/work/app', startup = 10_000, calls = 10, prompt, updatedAt = 1, firstIndex = 1, model = 'test-model' } = {}) {
  return {
    source,
    cwd,
    updatedAt,
    model,
    turnCount: 3,
    totals: { input: 0, cached: prompt ?? startup * calls, cacheWrite: 0 },
    usageBuckets: [{ calls }],
    turns: [
      { turnIndex: firstIndex + 1, entryInput: 50, entryCached: startup, entryCacheWrite: 0 },
      { turnIndex: firstIndex, entryInput: 100, entryCached: 0, entryCacheWrite: startup - 100, entryModel: model }
    ]
  };
}

test('startup is the first call prompt, re-sent on every call', () => {
  const result = sessionStartup(session({ startup: 10_000, calls: 10, prompt: 200_000 }), { overrides: PRICING });
  assert.equal(result.startupTokens, 10_000);
  assert.equal(result.calls, 10);
  assert.equal(result.resentTokens, 100_000);
  assert.equal(result.promptTokens, 200_000);
  // One full send at $3/M plus nine cache reads at $0.30/M.
  assert.ok(Math.abs(result.cost - (10_000 * 3 + 90_000 * 0.3) / 1e6) < 1e-12);
});

test('skips sessions whose first call is not in the log or not measured', () => {
  assert.equal(sessionStartup(session({ firstIndex: 5 })), null);
  assert.equal(sessionStartup({ turns: [{ turnIndex: 1, input: 500 }] }), null);
  assert.equal(sessionStartup({ turns: [] }), null);
  assert.equal(sessionStartup(null), null);
});

test('models without a known price are flagged as estimated', () => {
  assert.equal(sessionStartup(session(), { overrides: PRICING }).costEstimated, false);
  assert.equal(sessionStartup(session({ model: 'no-such-model-xyz' })).costEstimated, true);
});

test('groups by agent and folder and compares each bot with the agent\'s other bots', () => {
  const summary = summarizeStartup([
    session({ cwd: '/work/lean', startup: 10_000, updatedAt: 1 }),
    session({ cwd: '/work/mid', startup: 12_000 }),
    session({ cwd: '/work/fat', startup: 30_000, updatedAt: 2 }),
    session({ cwd: '/work/fat', startup: 36_000, updatedAt: 3 }),
    // A heavier agent on its own: not an outlier against Claude Code's bots.
    session({ source: 'codex', cwd: '/work/lean', startup: 50_000 }),
    session({ source: 'codex', cwd: '/work/other', startup: 45_000 }),
    session({ cwd: '/work/old', firstIndex: 40 })
  ], {
    sourceName: (source) => ({ claude: 'Claude Code', codex: 'Codex' })[source],
    sourceBadge: (source) => ({ tag: source === 'claude' ? 'CC' : 'CDX', color: '#ff8b6b' }),
    overrides: PRICING
  });

  assert.equal(summary.botCount, 5);
  assert.equal(summary.bots[0].tag, 'CC');
  assert.equal(summary.bots[0].color, '#ff8b6b');
  assert.equal(summary.heavyCount, 1);
  assert.equal(summary.skippedSessions, 1);
  const [fat, ...rest] = summary.bots;
  assert.equal(fat.agent, 'Claude Code');
  assert.equal(fat.folder, 'fat');
  assert.equal(fat.sessions, 2);
  assert.equal(fat.avgStartup, 33_000);
  assert.equal(fat.maxStartup, 36_000);
  assert.equal(fat.latestStartup, 36_000);
  assert.equal(fat.peerBots, 2);
  assert.equal(fat.peerMedian, 11_000);
  assert.equal(fat.ratio, 3);
  assert.equal(fat.heavy, true);
  assert.equal(fat.share, 1);
  // The rest, heaviest first, none flagged.
  assert.deepEqual(rest.map((bot) => [bot.agent, bot.folder, bot.heavy]), [
    ['Codex', 'lean', false],
    ['Codex', 'other', false],
    ['Claude Code', 'mid', false],
    ['Claude Code', 'lean', false]
  ]);
});

test('a bot alone for its agent has nothing to compare with', () => {
  const summary = summarizeStartup([session(), session({ source: 'codex' })]);
  for (const bot of summary.bots) {
    assert.equal(bot.ratio, null);
    assert.equal(bot.peerMedian, null);
    assert.equal(bot.heavy, false);
  }
});

test('an Orca bot is grouped by the bot, named for it, and listed before default sessions', () => {
  const summary = summarizeStartup([
    session({ cwd: '/work/big', startup: 15_000 }),
    session({ cwd: '/home/me/.orca/bots/probe', startup: 10_000, updatedAt: 1 }),
    session({ cwd: '/home/me/.orca/bots/probe/sub', startup: 12_000, updatedAt: 2 }),
    session({ cwd: '/work/small', startup: 9_000 })
  ], {
    botFor: (entry) => entry.cwd.includes('/.orca/bots/probe') ? { id: 'b1', name: 'Probe', avatar: 'mascot:F1' } : null
  });
  assert.deepEqual(summary.bots.map((bot) => bot.orcaBot?.name || bot.folder), ['Probe', 'big', 'small']);
  const [probe] = summary.bots;
  assert.equal(probe.sessions, 2);
  assert.equal(probe.avgStartup, 11_000);
  assert.deepEqual(probe.orcaBot, { id: 'b1', name: 'Probe', avatar: 'mascot:F1' });
  assert.equal(summary.bots[1].orcaBot, null);
});
