import { collectTelemetrySessions, listTelemetrySessions, readTelemetrySnapshot, setHostSessionSummaries, sourceBadge, sourceLabel } from './telemetry.mjs';
import { summarizeStartup } from './startup.mjs';
import { botForCwd, mascotCode, mascotImage, readOrcaBots } from './orca-bots.mjs';
import { agentIcon } from './orca-agent-icons.mjs';
import { loadPricingOverrides } from '../shared/antigravity-context/parser/pricing.mjs';
import { SESSION_LIMIT, summarizeSessions } from './summary.mjs';
import { readOrcaFocus } from './orca-focus.mjs';
import { checkForUpdate, runUpdate } from './self-update.mjs';
import { getCachedAccountUsage } from '../shared/antigravity-context/parser.mjs';
import { getCachedQuotaForSource, refreshQuotaForConversation } from './quota.mjs';

async function readHostSessions(orca, signal) {
  if (!orca.host.has('agent.listSessions')) {
    throw new Error('This Orca version does not provide Agent Session History.');
  }
  const result = await orca.host.call('agent.listSessions', { limit: SESSION_LIMIT }, { signal });
  return {
    sessions: Array.isArray(result.sessions) ? result.sessions : [],
    truncated: result.truncated === true
  };
}

async function findHostSessions(orca, signal) {
  try {
    return (await readHostSessions(orca, signal)).sessions;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    orca.log(`Could not read the current Orca session: ${message}`);
    return [];
  }
}

async function findFocusedWorkspaceId(orca, signal) {
  if (!orca.host.has('workspace.readContext')) return '';
  try {
    const context = await orca.host.call('workspace.readContext', {}, { signal });
    return typeof context?.workspaceId === 'string' ? context.workspaceId : '';
  } catch {
    return '';
  }
}

/**
 * The sessions the meter may follow, best first: those running in the
 * workspace Orca has focused (its tab), else every running one. Orca tells
 * plugins which workspace is focused but not which pane inside it, so with
 * two agents open in one workspace the caller follows whichever transcript
 * was written last (the agent in use).
 */
export function pickHostSessionIds(hostSessions, focusedWorkspaceId = '') {
  const running = hostSessions.filter((session) => session.running && typeof session.sessionId === 'string');
  const focused = focusedWorkspaceId ? running.filter((session) => session.workspaceId === focusedWorkspaceId) : [];
  return (focused.length > 0 ? focused : running).map((session) => session.sessionId);
}

export default function activate(orca) {
  orca.panels.handle('activity.snapshot', async (_input, { signal }) => {
    const summary = summarizeSessions(await readHostSessions(orca, signal));
    // Each agent's name and logo (as in Orca's sidebar), so rows show the logo.
    const agentLabels = {};
    const agentIcons = {};
    for (const id of new Set([...summary.agents.map((agent) => agent.name), ...summary.sessions.map((session) => session.agent)])) {
      agentLabels[id] = sourceLabel(id);
      agentIcons[id] = agentIcon(id);
    }
    return { ...summary, agentLabels, agentIcons };
  });

  // Startup context per bot, from the agents' own logs: Orca's session
  // history has no per-call figures.
  orca.panels.handle('activity.startup', async () => {
    const orcaBots = readOrcaBots();
    const summary = summarizeStartup(collectTelemetrySessions(), {
      sourceName: sourceLabel,
      sourceBadge,
      botFor: (session) => botForCwd(session.cwd, orcaBots),
      overrides: loadPricingOverrides()
    });
    // Each picture once, read from the installed Orca app: a mascot per bot
    // that wears one, and the agent's logo (as in Orca's sidebar) for the rest.
    const avatars = {};
    const agentIcons = {};
    for (const row of summary.bots) {
      const code = mascotCode(row.orcaBot?.avatar);
      if (code && !(code in avatars)) avatars[code] = mascotImage(code);
      if (!row.orcaBot && row.source && !(row.source in agentIcons)) agentIcons[row.source] = agentIcon(row.source);
    }
    return { ...summary, avatars, agentIcons };
  });

  orca.panels.handle('context.snapshot', async (input = {}) => {
    const conversationId = typeof input.conversationId === 'string' ? input.conversationId : '';
    const etag = typeof input.etag === 'string' ? input.etag : '';
    const sourceSeparator = conversationId.indexOf('|');
    const source = sourceSeparator > 0 ? conversationId.slice(0, sourceSeparator) : '';
    const snapshot = readTelemetrySnapshot(conversationId, etag, {
      accountUsage: getCachedAccountUsage(),
      accountQuota: getCachedQuotaForSource(source)
    });
    if (snapshot.hasData || snapshot.unchanged) {
      void refreshQuotaForConversation(conversationId).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        const provider = {
          antigravity: 'Antigravity',
          claude: 'Claude Code',
          codex: 'Codex',
          copilot: 'GitHub Copilot',
          kimi: 'Kimi'
        }[source] || source;
        orca.log(`Could not refresh ${provider} quota data: ${message}`);
      });
    }
    return snapshot;
  });

  orca.panels.handle('context.sessions', async (input = {}, { signal }) => {
    const [hostSessions, focusedWorkspaceId] = await Promise.all([
      findHostSessions(orca, signal),
      findFocusedWorkspaceId(orca, signal)
    ]);
    setHostSessionSummaries(hostSessions);
    const hostSessionIds = pickHostSessionIds(hostSessions, focusedWorkspaceId);
    const focus = readOrcaFocus({ workspaceId: focusedWorkspaceId });
    return listTelemetrySessions({
      query: input.query,
      limit: input.limit,
      cursor: input.cursor,
      since: input.since,
      movedAfter: input.movedAfter,
      hostSessionIds,
      focusedSessionId: focus?.sessionId,
      focusedAgent: focus?.agent
    });
  });

  // Polled often by the panel: which agent tab Orca has focused, so a switch
  // between two agents of one workspace shows within a second. Cheap (two
  // small reads); the panel re-lists sessions only when this changes.
  orca.panels.handle('context.focus', async (_input, { signal }) => {
    const workspaceId = await findFocusedWorkspaceId(orca, signal);
    const focus = readOrcaFocus({ workspaceId });
    return { workspaceId, tabId: focus?.tabId || '', sessionId: focus?.sessionId || '' };
  });

  orca.panels.handle('context.updateStatus', async (input = {}) => {
    return checkForUpdate({ force: input.force === true, local: input.local === true });
  });

  orca.panels.handle('context.update', async (input = {}) => {
    const requested = typeof input.expected === 'string' ? input.expected : undefined;
    const result = await runUpdate({ requested });
    if (!result.ok) orca.log(`Plugin update did not finish: ${result.error || 'unknown reason'}`);
    return { ...(await checkForUpdate({ local: true })), ...result };
  });
}
