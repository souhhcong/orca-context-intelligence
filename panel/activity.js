const $ = (id) => document.getElementById(id);
const number = new Intl.NumberFormat();
const COLLAPSED_KEY = 'ci.activity.collapsed';
// The Context panel's category colors, so an agent reads like a category.
const AGENT_COLORS = ['--c-files', '--c-thinking', '--c-skills', '--c-system', '--c-terminal', '--c-assistant', '--c-user', '--c-web', '--c-summary', '--c-mcp'];
let loading = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tokenLabel(value) {
  const tokens = Math.max(0, Math.floor(Number(value) || 0));
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(1)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return number.format(tokens);
}

function plural(count, noun) {
  return `${number.format(count)} ${noun}${count === 1 ? '' : 's'}`;
}

function money(value) {
  if (!Number.isFinite(value)) return '';
  return value >= 0.01 ? `$${value.toFixed(2)}` : '<$0.01';
}

function relativeTime(timestamp) {
  if (!timestamp) return 'Time unavailable';
  const delta = Math.max(0, Date.now() - timestamp);
  if (delta < 60_000) return 'Just now';
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  return `${Math.floor(delta / 86_400_000)}d ago`;
}

// Orca names the scheme on <html>; styles.css keys its fallbacks on data-theme.
function syncScheme() {
  const root = document.documentElement;
  let theme = root.classList.contains('dark') ? 'dark' : root.classList.contains('light') ? 'light' : '';
  if (!theme) theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  if (root.dataset.theme !== theme) root.dataset.theme = theme;
}

function emptyRow(text) {
  return element('p', 'activity-empty', text);
}

const DATA_IMAGE = /^data:image\/(png|webp|svg\+xml);base64,/;

/** An agent's logo as Orca's sidebar draws it, or null when there is none. */
function agentLogo(icon, label, className = 'agent-logo') {
  if (!icon?.url || !DATA_IMAGE.test(icon.url)) return null;
  const mark = element('span', `${className} is-agent${icon.kind === 'mask' ? ' is-mono' : ''}`);
  if (icon.kind === 'mask') {
    mark.style.setProperty('--logo', `url("${icon.url}")`);
  } else {
    const img = element('img');
    img.src = icon.url;
    img.alt = '';
    mark.append(img);
  }
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', label);
  mark.title = label;
  return mark;
}

function labelOf(snapshot, id) {
  return snapshot.agentLabels?.[id] || id;
}

function renderAgents(snapshot) {
  const agents = Array.isArray(snapshot.agents) ? snapshot.agents : [];
  const list = $('agents');
  const bar = $('agent-bar');
  list.replaceChildren();
  bar.replaceChildren();
  const total = agents.reduce((sum, agent) => sum + agent.tokens, 0);
  agents.forEach((agent, index) => {
    const color = `var(${AGENT_COLORS[index % AGENT_COLORS.length]})`;
    const label = labelOf(snapshot, agent.name);
    const share = total > 0 ? agent.tokens / total : 0;
    if (share > 0) {
      const segment = element('span');
      segment.style.flexGrow = String(share);
      segment.style.background = color;
      segment.title = `${label}: ${tokenLabel(agent.tokens)} tokens (${Math.round(share * 100)}%)`;
      bar.append(segment);
    }
    const row = element('div', 'agent-row');
    // The logo names the agent; its color still ties the row to the bar above.
    const mark = agentLogo(snapshot.agentIcons?.[agent.name], label) || element('span', 'agent-logo');
    mark.style.setProperty('--seg', color);
    mark.classList.add('has-seg');
    const name = element('span', 'agent-name', label);
    name.title = label;
    row.append(mark, name, element('span', 'agent-tokens num', tokenLabel(agent.tokens)), element('span', 'agent-sessions num', plural(agent.sessions, 'session')));
    list.append(row);
  });
  bar.hidden = total <= 0;
  $('agents-meta').textContent = agents.length ? plural(agents.length, 'agent') : '';
  if (!agents.length) list.append(emptyRow('No agent usage recorded yet.'));
}

// Orca's sky blue behind a mascot, as in its sidebar.
const MASCOT_TILE = '#b3dbf4';

/** A bot's mascot on its tile; else the agent's logo as Orca's sidebar draws it; else its tag. */
function botAvatar(bot, summary) {
  const code = /^mascot:([A-Z][0-9]{1,2})$/.exec(bot.orcaBot?.avatar || '')?.[1] || '';
  const image = code ? summary.avatars?.[code] : '';
  if (bot.orcaBot) {
    const tile = element('span', 'bot-avatar is-bot');
    tile.style.background = MASCOT_TILE;
    if (image) {
      const img = element('img');
      img.src = image;
      img.alt = '';
      tile.append(img);
    } else {
      tile.textContent = bot.orcaBot.name.trim().charAt(0).toUpperCase();
    }
    tile.setAttribute('aria-label', bot.orcaBot.name);
    return tile;
  }
  const logo = agentLogo(summary.agentIcons?.[bot.source], bot.agent, 'bot-avatar');
  if (logo) return logo;
  const chip = element('span', 'bot-avatar is-tag', bot.tag || bot.agent.slice(0, 2));
  if (bot.color) chip.style.setProperty('--agent', bot.color);
  chip.setAttribute('aria-label', bot.agent);
  return chip;
}

function renderStartup(summary) {
  const section = $('sec-startup');
  const list = $('startup');
  list.replaceChildren();
  section.classList.toggle('hidden', !summary);
  if (!summary) return;
  const bots = Array.isArray(summary.bots) ? summary.bots : [];
  if (bots.length) {
    const head = element('div', 'bot-row bot-head');
    head.append(element('span'), element('span', '', 'Bot'), element('span', 'bot-ratio', 'vs. others'), element('span', 'bot-value', 'Startup'));
    head.children[2].title = 'How its startup compares with the same agent\'s other bots: 2× means twice as big.';
    head.children[3].title = 'Tokens loaded before your first message is answered.';
    list.append(head);
  }
  for (const bot of bots) {
    const row = element('div', bot.heavy ? 'bot-row heavy' : 'bot-row');
    const name = bot.orcaBot?.name || bot.folder || bot.agent;
    const size = `${tokenLabel(bot.avgStartup)} tokens`;
    const percent = Math.round(bot.share * 100);
    // Plain words: what it loads, how that compares, what it costs.
    row.title = [
      bot.orcaBot ? `${name}, an Orca bot on ${bot.agent}` : `${name}, ${bot.agent}${bot.cwd ? ` in ${bot.cwd}` : ''}`,
      '',
      `Each chat starts with ${size} already loaded: the system prompt, tools, memory files and the first message.`,
      bot.ratio == null
        ? `There are no other ${bot.agent} bots to compare it with.`
        : bot.ratio >= 1.15
          ? `That's ${bot.ratio.toFixed(1)}× what a typical ${bot.agent} bot here loads (${tokenLabel(bot.peerMedian)}).`
          : bot.ratio <= 0.87
            ? `That's less than a typical ${bot.agent} bot here (${tokenLabel(bot.peerMedian)}).`
            : `That's about what a typical ${bot.agent} bot here loads (${tokenLabel(bot.peerMedian)}).`,
      `It's sent again with every request, so it was ${percent}% of what this bot read across ${plural(bot.calls, 'request')}${bot.cost != null ? `, costing at least ${money(bot.cost)}` : ''}.`
    ].join('\n');
    row.append(
      botAvatar(bot, summary),
      element('span', 'bot-name', name),
      element('span', 'bot-ratio num', bot.ratio == null ? '–' : `${bot.ratio.toFixed(1)}×`),
      element('span', 'bot-value num', tokenLabel(bot.avgStartup))
    );
    list.append(row);
  }
  if (!bots.length) list.append(emptyRow('No session logs with a measured first call yet.'));
  const meta = $('startup-meta');
  meta.textContent = summary.heavyCount > 0 ? `${number.format(summary.heavyCount)} oversized` : plural(summary.botCount || 0, 'bot');
  meta.title = [
    summary.heavyCount > 0 ? `${plural(summary.heavyCount, 'bot')} load${summary.heavyCount === 1 ? 's' : ''} twice or more what the agent's other bots do.` : '',
    summary.botCount > bots.length ? `Showing ${bots.length} of ${summary.botCount} bots.` : '',
    summary.skippedSessions > 0 ? `${plural(summary.skippedSessions, 'session')} left out: the first call isn't in the log.` : ''
  ].filter(Boolean).join(' ');
}

function renderSessions(snapshot) {
  const sessions = Array.isArray(snapshot.sessions) ? snapshot.sessions : [];
  const list = $('sessions');
  list.replaceChildren();
  for (const session of sessions) {
    const label = labelOf(snapshot, session.agent);
    const row = element('div', 'stack-row session-row');
    const logo = agentLogo(snapshot.agentIcons?.[session.agent], session.running ? `${label}, running` : label);
    const title = element('span', 'stack-title');
    if (logo) {
      logo.classList.toggle('is-running', session.running);
      title.append(logo);
    } else if (session.running) {
      const dot = element('span', 'running-dot');
      dot.title = 'Running';
      title.append(dot);
    }
    title.append(session.title);
    title.title = `${session.title}\n${label}${session.running ? ', running' : ''}`;
    const meta = [plural(session.messageCount, 'message'), `${tokenLabel(session.totalTokens)} tokens`];
    if (!logo) meta.unshift(label);
    row.append(
      title,
      element('span', 'stack-time num', relativeTime(session.updatedAt)),
      element('span', 'stack-meta num', meta.join(' · '))
    );
    list.append(row);
  }
  if (!sessions.length) list.append(emptyRow('No agent sessions found.'));
  $('sessions-meta').textContent = sessions.length ? `latest ${sessions.length}` : '';
}

function render(snapshot) {
  $('token-count').textContent = tokenLabel(snapshot.totalTokens);
  const meta = [plural(snapshot.totalSessions, 'session'), plural(snapshot.messageCount, 'message')];
  if (snapshot.runningCount > 0) meta.push(`${number.format(snapshot.runningCount)} running`);
  $('totals-meta').textContent = meta.join(' · ');
  $('truncated').classList.toggle('hidden', !snapshot.truncated);
  renderAgents(snapshot);
  renderSessions(snapshot);
  $('updated').textContent = `Updated ${new Date(snapshot.generatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  $('dashboard').classList.remove('hidden');
  $('status').classList.add('hidden');
}

function showStatus(title, sub = '', isError = false) {
  $('status-title').textContent = title;
  $('status-sub').textContent = sub;
  $('status-sub').classList.toggle('hidden', !sub);
  $('status').classList.toggle('is-error', isError);
  $('status').classList.remove('hidden');
}

async function refresh() {
  if (loading) return;
  loading = true;
  $('refresh').disabled = true;
  // Only the first load replaces the dashboard; later ones refresh in place.
  if ($('dashboard').classList.contains('hidden')) showStatus('Loading Agent Session History…');
  try {
    const [snapshot, startup] = await Promise.all([
      window.orca.plugin.request('activity.snapshot', {}, { timeoutMs: 15_000 }),
      // Read from local logs: an older worker or an unreadable log hides the
      // section instead of failing the panel.
      window.orca.plugin.request('activity.startup', {}, { timeoutMs: 30_000 }).catch(() => null)
    ]);
    render(snapshot);
    renderStartup(startup);
  } catch (error) {
    $('dashboard').classList.add('hidden');
    showStatus('Could not load Agent Session History', error.message, true);
  } finally {
    loading = false;
    $('refresh').disabled = false;
  }
}

function loadCollapsed() {
  try {
    const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]');
    return new Set(Array.isArray(saved) ? saved : []);
  } catch {
    return new Set();
  }
}

function setupSections() {
  const collapsed = loadCollapsed();
  for (const section of document.querySelectorAll('.collapsible[data-section]')) {
    const toggle = section.querySelector('.sec-toggle');
    const apply = (closed) => {
      section.classList.toggle('collapsed', closed);
      toggle.setAttribute('aria-expanded', String(!closed));
    };
    apply(collapsed.has(section.dataset.section));
    toggle.addEventListener('click', () => {
      const closed = !section.classList.contains('collapsed');
      apply(closed);
      if (closed) collapsed.add(section.dataset.section);
      else collapsed.delete(section.dataset.section);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
      } catch {}
    });
  }
}

syncScheme();
new MutationObserver(syncScheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
setupSections();
$('refresh').addEventListener('click', refresh);
refresh();
window.setInterval(refresh, 30_000);
