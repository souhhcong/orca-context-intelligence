import { resolveModelPricing } from '../shared/antigravity-context/parser/pricing.mjs';

export const STARTUP_BOT_LIMIT = 20;
// A bot is flagged once its startup context is this many times the median of
// the agent's other bots.
export const STARTUP_HEAVY_RATIO = 2;

function tokens(value) {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function folderName(cwd) {
  if (typeof cwd !== 'string' || !cwd) return '';
  const parts = cwd.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) || cwd;
}

function median(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * What a session's startup context weighs and costs. Startup is the prompt of
 * the session's very first model call: system prompt, tool definitions,
 * memory files (CLAUDE.md, AGENTS.md…) and the first user message. Every later
 * call re-sends it, so it is multiplied by the session's call count. The cost
 * is a floor: the first send at the input rate, every resend at the
 * cache-read rate (a cache miss pays more).
 *
 * Null when the first call isn't in the log (history trimmed) or its prompt
 * wasn't measured.
 */
export function sessionStartup(session, { overrides = {} } = {}) {
  const turns = Array.isArray(session?.turns) ? session.turns.filter(Boolean) : [];
  if (!turns.length) return null;
  const first = turns.reduce((a, b) => (b.turnIndex < a.turnIndex ? b : a));
  if (first.turnIndex !== 1) return null;
  const hasEntry = [first.entryInput, first.entryCached, first.entryCacheWrite].some(Number.isFinite);
  if (!hasEntry) return null;
  const startupTokens = tokens(first.entryInput) + tokens(first.entryCached) + tokens(first.entryCacheWrite);
  if (!startupTokens) return null;

  const bucketCalls = Array.isArray(session.usageBuckets)
    ? session.usageBuckets.reduce((sum, bucket) => sum + tokens(bucket?.calls), 0)
    : 0;
  const calls = Math.max(1, bucketCalls || tokens(session.turnCount) || turns.length);
  const totals = session.totals || {};
  const promptTokens = tokens(totals.input) + tokens(totals.cached) + tokens(totals.cacheWrite);
  const resentTokens = startupTokens * calls;

  const pricing = resolveModelPricing(first.entryModel || first.model || session.model || '', overrides);
  const cost = pricing
    ? (startupTokens * pricing.input + startupTokens * (calls - 1) * pricing.cachedInput) / 1e6
    : null;

  return {
    startupTokens,
    calls,
    resentTokens,
    promptTokens: Math.max(promptTokens, startupTokens),
    cost,
    costEstimated: Boolean(pricing?.estimated)
  };
}

/**
 * Startup context per bot (one agent in one folder), each compared with the
 * median of the same agent's other bots (agents differ several-fold in what
 * they load by design, so only like is compared with like): where a fat
 * system prompt, MCP server or memory file hides behind a reasonable session
 * total. Outliers first, then the heaviest.
 */
export function summarizeStartup(sessions, {
  sourceName = (source) => source,
  sourceBadge = () => ({ tag: '', color: '' }),
  // The Orca bot a session belongs to ({ id, name, avatar }), or null for a default session.
  botFor = () => null,
  overrides = {},
  limit = STARTUP_BOT_LIMIT
} = {}) {
  const bots = new Map();
  let skipped = 0;
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const startup = sessionStartup(session, { overrides });
    if (!startup) {
      skipped += 1;
      continue;
    }
    const orcaBot = botFor(session) || null;
    const key = orcaBot ? `orca-bot|${orcaBot.id}|${session.source}` : `${session.source}|${session.cwd || ''}`;
    let bot = bots.get(key);
    if (!bot) {
      const badge = sourceBadge(session.source) || {};
      bot = {
        key,
        orcaBot: orcaBot ? { id: orcaBot.id, name: orcaBot.name, avatar: orcaBot.avatar ?? null } : null,
        agent: sourceName(session.source),
        source: session.source,
        tag: badge.tag || '',
        color: badge.color || '',
        folder: folderName(session.cwd),
        cwd: session.cwd || '',
        sessions: 0,
        startupSum: 0,
        maxStartup: 0,
        latestStartup: 0,
        updatedAt: 0,
        calls: 0,
        resentTokens: 0,
        promptTokens: 0,
        cost: 0,
        costEstimated: false,
        priced: true
      };
      bots.set(key, bot);
    }
    bot.sessions += 1;
    bot.startupSum += startup.startupTokens;
    bot.maxStartup = Math.max(bot.maxStartup, startup.startupTokens);
    if (tokens(session.updatedAt) >= bot.updatedAt) {
      bot.updatedAt = tokens(session.updatedAt);
      bot.latestStartup = startup.startupTokens;
    }
    bot.calls += startup.calls;
    bot.resentTokens += startup.resentTokens;
    bot.promptTokens += startup.promptTokens;
    if (startup.cost == null) bot.priced = false;
    else bot.cost += startup.cost;
    if (startup.costEstimated) bot.costEstimated = true;
  }

  const rows = [...bots.values()].map(({ startupSum, ...bot }) => ({
    ...bot,
    avgStartup: Math.round(startupSum / bot.sessions),
    // Resends can exceed the measured prompts when compaction shrank later
    // calls below the startup size; cap at all of it.
    share: bot.promptTokens > 0 ? Math.min(1, bot.resentTokens / bot.promptTokens) : 0,
    cost: bot.priced ? bot.cost : null
  }));
  const byAgent = new Map();
  for (const bot of rows) {
    const list = byAgent.get(bot.agent) || [];
    list.push(bot);
    byAgent.set(bot.agent, list);
  }
  for (const bot of rows) {
    const others = byAgent.get(bot.agent).filter((other) => other !== bot).map((other) => other.avgStartup);
    bot.peerBots = others.length;
    bot.peerMedian = others.length ? Math.round(median(others)) : null;
    bot.ratio = bot.peerMedian > 0 ? bot.avgStartup / bot.peerMedian : null;
    bot.heavy = bot.ratio != null && bot.ratio >= STARTUP_HEAVY_RATIO;
    delete bot.priced;
  }
  // Flagged bots first, then Orca's own bots (the ones this section is
  // named for), then the heaviest.
  rows.sort((a, b) =>
    Number(b.heavy) - Number(a.heavy) ||
    Number(Boolean(b.orcaBot)) - Number(Boolean(a.orcaBot)) ||
    (b.heavy ? (b.ratio - a.ratio) : 0) ||
    b.avgStartup - a.avgStartup ||
    a.key.localeCompare(b.key));
  return {
    generatedAt: Date.now(),
    botCount: rows.length,
    heavyCount: rows.filter((bot) => bot.heavy).length,
    skippedSessions: skipped,
    bots: rows.slice(0, limit)
  };
}
