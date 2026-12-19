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
    const hostSessions = await findHostSessions(orca, signal);
    setHostSessionSummaries(hostSessions);
    const hostSessionId = hostSessions.find((session) => session.running)?.sessionId || '';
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
