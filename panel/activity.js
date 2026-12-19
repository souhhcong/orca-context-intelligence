const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat();
let loading = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tokenLabel(value) {
  const tokens = Math.max(0, Math.floor(Number(value) || 0));
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return number.format(tokens);
}

function plural(count, noun) {
  return `${number.format(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function relativeTime(timestamp) {
  if (!timestamp) return 'Time unavailable';
  const delta = Math.max(0, Date.now() - timestamp);
  if (delta < 60_000) return 'Just now';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  return `${Math.floor(delta / 86_400_000)}d ago`;
}

function renderAgents(agents) {
  const list = $('agents');
  list.replaceChildren();
  const largest = Math.max(1, ...agents.map((agent) => agent.tokens));
  for (const agent of agents) {
    const row = element('article', 'agent-row');
    const details = element('div');
    const line = element('div', 'agent-line');
    line.append(element('strong', '', agent.name), element('span', '', tokenLabel(agent.tokens)));
    details.append(line);
    const track = element('div', 'bar');
    const fill = element('span', 'bar-fill');
    fill.style.width = `${Math.max(0, Math.min(100, (agent.tokens / largest) * 100))}%`;
    track.append(fill);
    row.append(details, element('span', 'agent-sessions', plural(agent.sessions, 'session')), track);
    list.append(row);
  }
  if (!agents.length) list.append(element('p', 'empty', 'No agent usage recorded yet.'));
}

function renderSessions(sessions) {
  const list = $('sessions');
  list.replaceChildren();
  for (const session of sessions) {
    const row = element('article', 'session-row');
    const main = element('div', 'session-main');
    const labels = element('div', 'session-labels');
    labels.append(element('strong', '', session.agent));
    if (session.running) labels.append(element('span', 'live', 'Running'));
    // The title truncates on its own line so a long one never hides the counts.
    const title = element('span', 'session-meta session-title', session.title);
    title.title = session.title;
    main.append(
      labels,
      title,
      element('span', 'session-meta', `${plural(session.messageCount, 'message')} · ${tokenLabel(session.totalTokens)} tokens`)
    );
    row.append(main, element('span', 'session-time', relativeTime(session.updatedAt)));
    list.append(row);
  }
  if (!sessions.length) list.append(element('p', 'empty', 'No agent sessions found.'));
}

function render(snapshot) {
  $('session-count').textContent = number.format(snapshot.totalSessions);
  $('message-count').textContent = number.format(snapshot.messageCount);
  $('token-count').textContent = tokenLabel(snapshot.totalTokens);
  $('running-count').textContent = number.format(snapshot.runningCount);
  $('truncated').hidden = !snapshot.truncated;
  renderAgents(snapshot.agents);
  renderSessions(snapshot.sessions);
  $('updated').textContent = `Updated ${new Date(snapshot.generatedAt).toLocaleTimeString()}`;
  $('dashboard').hidden = false;
  $('status').hidden = true;
}

async function refresh() {
  if (loading) return;
  loading = true;
  $('refresh').disabled = true;
  $('status').hidden = false;
  $('status').textContent = 'Loading Agent Session History…';
  try {
    const snapshot = await window.orca.plugin.request('activity.snapshot', {}, { timeoutMs: 15_000 });
    render(snapshot);
  } catch (error) {
    $('dashboard').hidden = true;
    $('status').textContent = `Could not load Agent Session History: ${error.message}`;
  } finally {
    loading = false;
    $('refresh').disabled = false;
  }
}

$('refresh').addEventListener('click', refresh);
refresh();
window.setInterval(refresh, 30_000);
