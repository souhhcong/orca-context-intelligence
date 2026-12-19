export const SESSION_LIMIT = 200;
export const DISPLAY_SESSION_LIMIT = 30;

function count(value) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function summarizeSessions(result) {
  const sessions = Array.isArray(result?.sessions)
    ? result.sessions
        .filter((session) => session && typeof session === 'object')
        .map((session) => ({
          sessionId: typeof session.sessionId === 'string' ? session.sessionId : '',
          title: typeof session.title === 'string' && session.title.trim() ? session.title : 'Untitled session',
          agent: typeof session.agent === 'string' && session.agent.trim() ? session.agent : 'Unknown agent',
          updatedAt: count(session.updatedAt),
          messageCount: count(session.messageCount),
          totalTokens: count(session.totalTokens),
          running: session.running === true
        }))
    : [];
  const agents = new Map();
  let totalTokens = 0;
  let messageCount = 0;
  let runningCount = 0;

  for (const session of sessions) {
    totalTokens += session.totalTokens;
    messageCount += session.messageCount;
    if (session.running) runningCount += 1;
    const aggregate = agents.get(session.agent) || { name: session.agent, sessions: 0, tokens: 0 };
    aggregate.sessions += 1;
    aggregate.tokens += session.totalTokens;
    agents.set(session.agent, aggregate);
  }

  sessions.sort((a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId));
  return {
    generatedAt: Date.now(),
    totalSessions: sessions.length,
    totalTokens,
    messageCount,
    runningCount,
    truncated: result?.truncated === true,
    agents: [...agents.values()].sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name)),
    sessions: sessions.slice(0, DISPLAY_SESSION_LIMIT)
  };
}
