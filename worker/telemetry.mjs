import { analyzeTranscriptSteps } from '../shared/antigravity-context/parser/analyze.mjs';
import { computeCostSummary, loadPricingOverrides } from '../shared/antigravity-context/parser/pricing.mjs';
import { readContextSnapshot } from '../shared/antigravity-context/parser/snapshot.mjs';
import { findAppDataDirs } from '../shared/antigravity-context/parser/platform.mjs';
import { summarizeSubagents } from '../shared/antigravity-context/parser/subagents.mjs';
import { isMeasuredTurn } from '../shared/antigravity-context/parser/transcript.mjs';
import { statSync } from 'node:fs';
import { collectAllSessions } from '../vendor/orca-turn-metrics/src/adapters/index.ts';
import { defaultHomeDir } from '../vendor/orca-turn-metrics/src/adapters/common.ts';
import { ORCA_TUI_AGENT_NAMES, SOURCE_LABELS } from '../vendor/orca-turn-metrics/src/protocol.ts';
import { getQuotaCapability } from './quota.mjs';
import { STEP_SOURCES, readTranscriptSteps } from './transcript-steps.mjs';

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
let sessionCacheHome = '';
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
  const cached = homeDir === defaultHomeDir();
  if (cached && homeDir === sessionCacheHome && Date.now() < sessionCacheExpiresAt) return sessionCache;
  const sessions = collectAllSessions(EMPTY_CONFIG, homeDir, SESSION_LIMIT, [], SESSION_MAX_AGE_MS);
  if (cached) {
    sessionCache = sessions;
    sessionCacheHome = homeDir;
    sessionCacheExpiresAt = Date.now() + SESSION_CACHE_MS;
  }
  return sessions;
}

/** Every local agent session the adapters read (cached for a second). */
export function collectTelemetrySessions(homeDir = defaultHomeDir()) {
  return collectSessions(homeDir);
}

export function sourceLabel(source) {
  return SOURCE_LABELS[source]?.name || ORCA_TUI_AGENT_NAMES[source] || source;
}

/** An agent's short tag (CC, CDX, AGY…) and brand color, for its avatar. */
export function sourceBadge(source) {
  const label = SOURCE_LABELS[source];
  return { tag: label?.tag || String(source || '?').slice(0, 3).toUpperCase(), color: label?.color || '' };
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

// The agent tab Orca has focused wins (matched on the agent's own session id,
// its agent breaking a tie between sources). Else, of several candidates
// (agents open in the focused workspace), `sessions` being newest first, the
// one whose transcript changed last; Orca's own list can lag by tens of
// seconds.
function currentSessionId(sessions, hostSessionIds, focusedSessionId = '', focusedAgent = '') {
  const candidates = new Set(hostSessionIds.filter(Boolean));
  const focused = focusedSessionId ? sessions.filter((entry) => entry.sessionId === focusedSessionId) : [];
  const session =
    focused.find((entry) => entry.source === focusedAgent) ||
    focused[0] ||
    sessions.find((entry) => candidates.has(entry.sessionId)) ||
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
  hostSessionIds = [hostSessionId],
  focusedSessionId = '',
  focusedAgent = '',
  homeDir = defaultHomeDir()
} = {}) {
  const sessions = collectSessions(homeDir).sort((a, b) => b.updatedAt - a.updatedAt || sessionKey(a).localeCompare(sessionKey(b)));
  const current = currentSessionId(sessions, hostSessionIds, focusedSessionId, focusedAgent);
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

function tokens(value) {
  return Math.max(0, Number(value) || 0);
}

/**
 * One analyzer step per provider turn. A turn's input/cached/cacheWrite are
 * summed over every model call in it, so they are not a prompt size: a turn
 * with 20 tool-use calls on a 200K context would read as 4M. The analyzer
 * treats each step as a single call, so use the turn's first call (the one
 * sent after the idle gap, which is also what cache survival is about) and
 * fall back to the sums only when the adapter did not report it.
 */
function providerSteps(session) {
  return (session.turns || [])
    .filter((turn) => turn && turn.endContextMeasured !== false)
    .slice()
    .sort((a, b) => a.startedAt - b.startedAt || a.turnIndex - b.turnIndex)
    .map((turn, index) => {
      const hasEntry = [turn.entryInput, turn.entryCached, turn.entryCacheWrite].some(Number.isFinite);
      const input = hasEntry ? turn.entryInput : turn.input;
      const cached = hasEntry ? turn.entryCached : turn.cached;
      const cacheWrite = hasEntry ? turn.entryCacheWrite : turn.cacheWrite;
      return {
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        step_index: turn.turnIndex,
        created_at: Number.isFinite(turn.startedAt) ? new Date(turn.startedAt).toISOString() : undefined,
        model: (hasEntry && turn.entryModel) || turn.endModel || turn.model || session.model,
        input_tokens: tokens(input) + tokens(cacheWrite),
        cache_read_tokens: tokens(cached),
        output_tokens: tokens(turn.output),
        provider_turn_index: index
      };
    });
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

/**
 * The session's own transcript as analyzer steps, for the sources that
 * convert (Claude Code, Qoder CLI, Codex): every call with its tool calls
 * and results, so the snapshot gets categories, hogs, waste and cache-miss
 * causes. Null for other sources, or when the transcript has no model call.
 */
function transcriptSteps(session) {
  if (!STEP_SOURCES.has(session.source) || !session.filePath) return null;
  let read = null;
  try {
    read = readTranscriptSteps(session.source, session.filePath);
  } catch {
    return null;
  }
  return read && read.steps.some(isMeasuredTurn) ? read : null;
}

/** A Claude Code subagent's transcript: `<session>/subagents/agent-<id>.jsonl`. */
function claudeChildResolver(filePath) {
  const sessionDir = filePath.replace(/\.jsonl$/, '');
  return (link) => {
    const path = `${sessionDir}/subagents/agent-${link.id}.jsonl`;
    let stat;
    try {
      stat = statSync(path);
    } catch {
      return null;
    }
    if (!stat.isFile()) return null;
    return {
      path,
      stat: { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs },
      analyze: () => analyzeTranscriptSteps(readTranscriptSteps('claude', path, { subagent: true })?.steps || [], stat.size, stat.mtimeMs)
    };
  };
}

function childSignature(links, resolve) {
  return links.slice(0, 24).map((link) => {
    const child = resolve(link);
    return child ? `${child.stat.size}:${child.stat.mtimeMs}` : '-';
  }).join(',');
}

export function buildProviderSnapshot(session, conversationId, etag = '', { accountQuota = null } = {}) {
  const read = transcriptSteps(session);
  const steps = read ? read.steps : providerSteps(session);
  if (!steps.length) return { conversationId, etag: 'empty', hasData: false };

  const sourceName = SOURCE_LABELS[session.source]?.name || session.source;
  const links = read?.subagentLinks || [];
  const resolveChild = links.length && session.filePath ? claudeChildResolver(session.filePath) : null;
  const lastStep = steps.at(-1);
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
    accountQuota?.fetchedAtMs || '',
    read ? `${steps.length}.${lastStep?.content_length || 0}.${read.autoCompacts.length}` : '',
    resolveChild ? childSignature(links, resolveChild) : ''
  ].join(':');
  const nextEtag = `provider:${session.source}:${session.sessionId}:${signature}`;
  if (etag && etag === nextEtag) return { conversationId, unchanged: true, etag: nextEtag };

  const snapshot = analyzeTranscriptSteps(steps, 0, session.updatedAt);
  snapshot.conversationId = conversationId;
  snapshot.etag = nextEtag;
  snapshot.rawModel = session.model || snapshot.rawModel;
  snapshot.modelName = session.model || snapshot.modelName;
  snapshot.modelContextLimit = session.contextWindowTokens || snapshot.modelContextLimit;
  snapshot.turnCount = session.turnCount || snapshot.turnCount;
  const latestCall = session.latestContext;
  if (read) {
    // Charted call by call from the transcript, like Antigravity's. The
    // adapter's latest call splits the prompt into new input and cache
    // writes, which the steps keep together.
    if (latestCall && !snapshot.compactedPending) {
      snapshot.cache.cachedPrefix = tokens(latestCall.cached);
      snapshot.cache.newInput = tokens(latestCall.input);
      snapshot.cache.cacheWrite = tokens(latestCall.cacheWrite);
    } else {
      snapshot.cache.cacheWrite = 0;
    }
    // Where the agent compacted on its own (Claude Code logs it): the room
    // the session really has, whatever the model's window.
    const auto = read.autoCompacts.at(-1);
    if (auto?.tokens > 0) {
      snapshot.autoCompactLimit = Math.min(auto.tokens, snapshot.modelContextLimit || auto.tokens);
      snapshot.autoCompactSource = 'observed';
    }
  } else {
    // The latest call's prompt, not the latest turn's: a turn's fields are
    // summed over all of its calls.
    snapshot.currentContext = latestCall
      ? tokens(latestCall.input) + tokens(latestCall.cached) + tokens(latestCall.cacheWrite)
      : snapshot.currentContext;
    // Adapters keep only the newest MAX_KEPT_TURNS turns, so the analyzer's
    // 1-based numbering would call turn 102 "T1". Label turns by the
    // provider's index, and drop the first kept turn's growth when earlier
    // turns were cut off: without its predecessor the whole context would
    // read as growth.
    const truncatedHistory = steps.length > 0 && steps[0].step_index > 1;
    let firstMeasured = true;
    for (const turn of snapshot.turns || []) {
      if (turn.isCheckpoint) continue;
      if (Number.isFinite(turn.stepIndex) && turn.stepIndex > 0) turn.turn = turn.stepIndex;
      if (firstMeasured && truncatedHistory) turn.deltaTokens = null;
      firstMeasured = false;
    }
    // A step is dated at its turn's start, but the cache was last refreshed by
    // the turn's final call: a long agentic turn would otherwise read as cold
    // while it is still making calls.
    const lastCallMs = Math.max(tokens(session.latestTurn?.endedAt), tokens(session.latestTurn?.startedAt));
    const stepLastMs = tokens(snapshot.cache.lastTurnMs);
    if (lastCallMs > stepLastMs) {
      for (const entry of snapshot.cache.models || []) {
        if (tokens(entry.lastTurnMs) === stepLastMs) entry.lastTurnMs = lastCallMs;
      }
      snapshot.cache.lastTurnMs = lastCallMs;
    }
    snapshot.cache.lastOutput = session.latestTurn?.output ?? snapshot.cache.lastOutput;
    if (latestCall) {
      snapshot.cache.cachedPrefix = tokens(latestCall.cached);
      snapshot.cache.newInput = tokens(latestCall.input);
      snapshot.cache.cacheWrite = tokens(latestCall.cacheWrite);
    } else {
      snapshot.cache.cacheWrite = tokens(snapshot.cache.cacheWrite);
    }
  }
  snapshot.cache.peakContext = Math.max(tokens(snapshot.cache.peakContext), tokens(snapshot.currentContext));
  snapshot.cache.totalCacheRead = session.totals?.cached ?? snapshot.cache.totalCacheRead;
  snapshot.cache.totalOutput = session.totals?.output ?? snapshot.cache.totalOutput;
  const latestContextTokens = snapshot.cache.cachedPrefix + snapshot.cache.newInput + snapshot.cache.cacheWrite;
  snapshot.cache.cacheRate = latestContextTokens > 0
    ? snapshot.cache.cachedPrefix / latestContextTokens
    : 0;
  snapshot.providerUsage = !read && session.latestContext
    ? {
        inputTokens: Math.max(0, session.latestContext.input || 0),
        cachedTokens: Math.max(0, session.latestContext.cached || 0),
        cacheWriteTokens: Math.max(0, session.latestContext.cacheWrite || 0)
      }
    : null;
  snapshot.reasoningTokens = Math.max(0, session.latestTurn?.reasoning || 0);
  const pricing = loadPricingOverrides();
  snapshot.cost = computeCostSummary(costTurns(session), { overrides: pricing });
  if (accountQuota) snapshot.cost.quota = accountQuota;
  snapshot.subagentLinks = links;
  snapshot.subagents = resolveChild ? summarizeSubagents(links, { pricing, resolveChild }) : null;
  const quotaCapability = getQuotaCapability(session.source);
  snapshot.coverage = {
    source: sourceName,
    breakdown: Boolean(read),
    toolDetails: Boolean(read),
    subagents: Boolean(read) && (session.source === 'claude' || session.source === 'qoder'),
    quota: Boolean(accountQuota),
    quotaReason: accountQuota ? '' : quotaCapability.reason,
    measuredContext: Boolean(read) || session.hasMeasuredContext !== false
  };
  return jsonSafeSnapshot(snapshot);
}

export function readTelemetrySnapshot(conversationId, etag = '', { accountUsage, accountQuota = null, homeDir = defaultHomeDir() } = {}) {
  const key = parseSessionKey(conversationId);
  if (!key) return { conversationId, etag: 'empty', hasData: false };

  if (key.source === 'antigravity') {
    const snapshot = readContextSnapshot(key.sessionId, {
      etag,
      accountUsage,
      siblingBudgetMs: 100,
      ...(homeDir === defaultHomeDir() ? {} : { appDataDirs: findAppDataDirs({ home: homeDir }) })
    });
    if (snapshot?.hasData || snapshot?.unchanged) {
      return jsonSafeSnapshot({ ...snapshot, conversationId });
    }
  }

  const session = collectSessions(homeDir).find(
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

