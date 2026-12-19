import { analyzeTranscriptSteps } from '../shared/antigravity-context/parser/analyze.mjs';
import { computeCostSummary, loadPricingOverrides } from '../shared/antigravity-context/parser/pricing.mjs';
import { readContextSnapshot } from '../shared/antigravity-context/parser/snapshot.mjs';
import { collectAllSessions } from '../vendor/orca-turn-metrics/src/adapters/index.ts';
import { defaultHomeDir } from '../vendor/orca-turn-metrics/src/adapters/common.ts';
import { SOURCE_LABELS } from '../vendor/orca-turn-metrics/src/protocol.ts';
import { getQuotaCapability } from './quota.mjs';

const SESSION_LIMIT = 250;
const SESSION_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const PAGE_LIMIT = 100;
const SESSION_CACHE_MS = 1_000;
const EMPTY_CONFIG = {
  enabledSources: {},
  opencodeDbPath: '',
  piSessionsPath: '',
  hermesStatePath: '',
  dshSessionsPath: '',
  zcodeDbPath: ''
};
let sessionCache = [];
let sessionCacheExpiresAt = 0;
const hostSessionById = new Map();

function sessionKey(session) {
  return `${session.source}|${encodeURIComponent(session.sessionId)}`;
}

function parseSessionKey(value) {
  if (typeof value !== 'string') return null;
  const separator = value.indexOf('|');
  if (separator <= 0) return null;
  try {
    return {
      source: value.slice(0, separator),
      sessionId: decodeURIComponent(value.slice(separator + 1))
    };
  } catch {
    return null;
  }
}

function jsonSafeSnapshot(snapshot) {
  const serialized = JSON.stringify(snapshot);
  if (serialized === undefined) {
    throw new TypeError('Context telemetry snapshot is not serializable.');
  }
  return JSON.parse(serialized);
}

function collectSessions(homeDir = defaultHomeDir()) {
  if (homeDir === defaultHomeDir() && Date.now() < sessionCacheExpiresAt) return sessionCache;
  const sessions = collectAllSessions(EMPTY_CONFIG, homeDir, SESSION_LIMIT, [], SESSION_MAX_AGE_MS);
  if (homeDir === defaultHomeDir()) {
    sessionCache = sessions;
    sessionCacheExpiresAt = Date.now() + SESSION_CACHE_MS;
  }
  return sessions;
}

export function setHostSessionSummaries(sessions) {
  hostSessionById.clear();
  for (const session of Array.isArray(sessions) ? sessions : []) {
    if (typeof session?.sessionId !== 'string') continue;
    hostSessionById.set(session.sessionId, {
      agent: typeof session.agent === 'string' ? session.agent : 'Agent',
      messageCount: Number.isFinite(session.messageCount) ? session.messageCount : 0,
      totalTokens: Number.isFinite(session.totalTokens) ? session.totalTokens : 0
    });
  }
}

function choiceForSession(session) {
  const sourceName = SOURCE_LABELS[session.source]?.name || session.source;
  return {
    id: sessionKey(session),
    title: `${sourceName}: ${session.title || session.sessionId}`,
    mtimeMs: session.updatedAt,
    isSubagent: false
  };
}

function parseCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor) return null;
  const separator = cursor.indexOf(':');
  const mtimeMs = Number(cursor.slice(0, separator));
  if (separator < 0 || !Number.isFinite(mtimeMs)) return null;
  return { mtimeMs, id: cursor.slice(separator + 1) };
}

function afterCursor(session, cursor) {
  if (!cursor) return true;
  const choice = choiceForSession(session);
  return choice.mtimeMs < cursor.mtimeMs || (choice.mtimeMs === cursor.mtimeMs && choice.id > cursor.id);
}

function afterMovedCursor(session, cursor) {
  if (!cursor) return true;
  const choice = choiceForSession(session);
  return choice.mtimeMs > cursor.mtimeMs || (choice.mtimeMs === cursor.mtimeMs && choice.id > cursor.id);
}

function matchesQuery(session, query) {
  if (!query) return true;
  const sourceName = SOURCE_LABELS[session.source]?.name || session.source;
  const needle = query.toLocaleLowerCase();
  return `${sourceName} ${session.title} ${session.sessionId}`.toLocaleLowerCase().includes(needle);
}

function currentSessionId(sessions, hostSessionId) {
  const session =
    sessions.find((entry) => hostSessionId && entry.sessionId === hostSessionId) ||
    sessions.find((entry) => entry.running);
  return session ? sessionKey(session) : '';
}

export function listTelemetrySessions({
  query = '',
  limit = 20,
  cursor = '',
  since = null,
  movedAfter = '',
  hostSessionId = '',
  homeDir = defaultHomeDir()
} = {}) {
  const sessions = collectSessions(homeDir).sort((a, b) => b.updatedAt - a.updatedAt || sessionKey(a).localeCompare(sessionKey(b)));
  const current = currentSessionId(sessions, hostSessionId);
  const normalizedQuery = typeof query === 'string' ? query.trim().slice(0, 200) : '';
  const filtered = sessions.filter((session) => matchesQuery(session, normalizedQuery));
  const pageSize = Math.max(0, Math.min(PAGE_LIMIT, Math.floor(Number(limit) || 0)));
  const asOf = Date.now();

  if (Number.isFinite(since) && pageSize === 0) {
    const changed = filtered.filter((session) => session.updatedAt > since);
    const movedCursor = parseCursor(movedAfter);
    const moved = changed.filter((session) => afterMovedCursor(session, movedCursor)).slice(0, PAGE_LIMIT);
    return {
      sessions: [],
      moved: moved.map(choiceForSession),
      movedMore: changed.length > moved.length,
      hasMore: false,
      current,
      pinned: null,
      asOf
    };
  }

  const start = parseCursor(cursor);
  const remaining = filtered.filter((session) => afterCursor(session, start));
  const page = remaining.slice(0, pageSize);
  return {
    sessions: page.map(choiceForSession),
    hasMore: remaining.length > page.length,
    current,
    pinned: null,
    asOf
  };
}

function providerSteps(session) {
  return (session.turns || [])
    .filter((turn) => turn && turn.endContextMeasured !== false)
    .slice()
    .sort((a, b) => a.startedAt - b.startedAt || a.turnIndex - b.turnIndex)
    .map((turn, index) => ({
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      step_index: turn.turnIndex,
      created_at: Number.isFinite(turn.startedAt) ? new Date(turn.startedAt).toISOString() : undefined,
      model: turn.endModel || turn.model || session.model,
      input_tokens: Math.max(0, turn.input || 0) + Math.max(0, turn.cacheWrite || 0),
      cache_read_tokens: Math.max(0, turn.cached || 0),
      output_tokens: Math.max(0, turn.output || 0),
      provider_turn_index: index
    }));
}

function costTurns(session) {
  const buckets = Array.isArray(session.usageBuckets) && session.usageBuckets.length
    ? session.usageBuckets
    : session.turns || [];
  return buckets.map((bucket, index) => {
    const model = bucket.model || bucket.endModel || bucket.modelName || session.model || '';
    return {
      turn: index + 1,
      model,
      modelName: model,
      newInputTokens: Math.max(0, bucket.input || 0) + Math.max(0, bucket.cacheWrite || 0),
      cacheReadTokens: Math.max(0, bucket.cached || 0),
      outputTokens: Math.max(0, bucket.output || 0)
    };
  });
}

export function buildProviderSnapshot(session, conversationId, etag = '', { accountQuota = null } = {}) {
  const steps = providerSteps(session);
  if (!steps.length) return { conversationId, etag: 'empty', hasData: false };

  const sourceName = SOURCE_LABELS[session.source]?.name || session.source;
  const signature = [
    session.updatedAt,
    session.turnCount,
    session.totals?.input,
    session.totals?.cached,
    session.totals?.cacheWrite,
    session.totals?.output,
    session.totals?.reasoning,
    session.latestContext?.input,
    session.latestContext?.cached,
    session.latestContext?.cacheWrite,
    session.latestContext?.reasoning,
    accountQuota?.fetchedAtMs || ''
  ].join(':');
  const nextEtag = `provider:${session.source}:${session.sessionId}:${signature}`;
  if (etag && etag === nextEtag) return { conversationId, unchanged: true, etag: nextEtag };

  const snapshot = analyzeTranscriptSteps(steps, 0, session.updatedAt);
  snapshot.conversationId = conversationId;
  snapshot.etag = nextEtag;
  snapshot.rawModel = session.model || snapshot.rawModel;
  snapshot.modelName = session.model || snapshot.modelName;
  snapshot.modelContextLimit = session.contextWindowTokens || snapshot.modelContextLimit;
  snapshot.currentContext = session.latestContext
    ? session.latestContext.input + session.latestContext.cached + session.latestContext.cacheWrite
    : snapshot.currentContext;
  snapshot.turnCount = session.turnCount || snapshot.turnCount;
  snapshot.cache.totalCacheRead = session.totals?.cached ?? snapshot.cache.totalCacheRead;
  snapshot.cache.totalOutput = session.totals?.output ?? snapshot.cache.totalOutput;
  snapshot.cache.lastOutput = session.latestTurn?.output ?? snapshot.cache.lastOutput;
  snapshot.cache.cachedPrefix = session.latestTurn?.cached ?? snapshot.cache.cachedPrefix;
  snapshot.cache.newInput = session.latestTurn?.input ?? snapshot.cache.newInput;
  snapshot.cache.cacheWrite = session.latestTurn?.cacheWrite ?? 0;
  const latestContextTokens = snapshot.cache.cachedPrefix + snapshot.cache.newInput + snapshot.cache.cacheWrite;
  snapshot.cache.cacheRate = latestContextTokens > 0
    ? snapshot.cache.cachedPrefix / latestContextTokens
    : 0;
  snapshot.providerUsage = session.latestContext
    ? {
        inputTokens: Math.max(0, session.latestContext.input || 0),
        cachedTokens: Math.max(0, session.latestContext.cached || 0),
        cacheWriteTokens: Math.max(0, session.latestContext.cacheWrite || 0)
      }
    : null;
  snapshot.reasoningTokens = Math.max(0, session.latestTurn?.reasoning || 0);
  snapshot.cost = computeCostSummary(costTurns(session), { overrides: loadPricingOverrides() });
  if (accountQuota) snapshot.cost.quota = accountQuota;
  snapshot.subagents = null;
  const quotaCapability = getQuotaCapability(session.source);
  snapshot.coverage = {
    source: sourceName,
    breakdown: false,
    toolDetails: false,
    subagents: false,
    quota: Boolean(accountQuota),
    quotaReason: accountQuota ? '' : quotaCapability.reason,
    measuredContext: session.hasMeasuredContext !== false
  };
  return jsonSafeSnapshot(snapshot);
}

export function readTelemetrySnapshot(conversationId, etag = '', { accountUsage, accountQuota = null } = {}) {
  const key = parseSessionKey(conversationId);
  if (!key) return { conversationId, etag: 'empty', hasData: false };

  if (key.source === 'antigravity') {
    const snapshot = readContextSnapshot(key.sessionId, {
      etag,
      accountUsage,
      siblingBudgetMs: 100
    });
    if (snapshot?.hasData || snapshot?.unchanged) {
      return jsonSafeSnapshot({ ...snapshot, conversationId });
    }
  }

  const session = collectSessions().find(
    (entry) => entry.source === key.source && entry.sessionId === key.sessionId
  );
  const snapshot = session
    ? buildProviderSnapshot(session, conversationId, etag, { accountQuota })
    : { conversationId, etag: 'empty', hasData: false };
  if (!snapshot.hasData && !snapshot.unchanged) {
    const hostSummary = hostSessionById.get(key.sessionId);
    if (hostSummary) snapshot.hostSummary = hostSummary;
  }
  return snapshot;
}

