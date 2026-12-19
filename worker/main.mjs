import { listTelemetrySessions, readTelemetrySnapshot, setHostSessionSummaries } from './telemetry.mjs';
import { SESSION_LIMIT, summarizeSessions } from './summary.mjs';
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
 * The session the meter follows: the newest one running in the workspace
 * Orca has focused (its tab), else the newest running anywhere. Orca names
 * no focused pane, so of two agents running in one workspace the one that
 * wrote last wins.
 */
export function pickHostSessionId(hostSessions, focusedWorkspaceId = '') {
  const running = hostSessions.filter((session) => session.running);
  const focused = focusedWorkspaceId && running.find((session) => session.workspaceId === focusedWorkspaceId);
  return (focused || running[0])?.sessionId || '';
}

export default function activate(orca) {
  orca.panels.handle('activity.snapshot', async (_input, { signal }) => {
    return summarizeSessions(await readHostSessions(orca, signal));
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
    const hostSessionId = pickHostSessionId(hostSessions, focusedWorkspaceId);
    return listTelemetrySessions({
      query: input.query,
      limit: input.limit,
      cursor: input.cursor,
      since: input.since,
      movedAfter: input.movedAfter,
      hostSessionId
    });
  });
}
