#!/usr/bin/env node
// Renders the marketplace images (images/icon.png, cover.png, screenshot-*.png)
// from the real panels, fed a made-up Claude Code session that goes through
// the same parser and snapshot code as a live one. Nothing from this machine's
// agent history is read. Run: node scripts/listing-images.mjs [--panels-only]

import '../test/isolate-env.mjs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { parseClaudeFile } from '../vendor/orca-turn-metrics/src/adapters/claude.ts';
import { buildProviderSnapshot } from '../worker/telemetry.mjs';
import { normalizeClaudeQuotaResponse } from '../worker/quota.mjs';
import { summarizeSessions } from '../worker/summary.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outDir = join(root, 'images');
const panelsOnly = process.argv.includes('--panels-only');
const shotDir = panelsOnly ? join(tmpdir(), 'ci-listing-panels') : mkdtempSync(join(tmpdir(), 'ci-listing-'));
mkdirSync(shotDir, { recursive: true });

// ---- A made-up session --------------------------------------------------

const NOW = Date.now();
const SESSION = '3f6b2a10-8c4d-4e5f-9a1b-2c3d4e5f6a7b';
const MODEL = 'claude-sonnet-4-5';
const CHARS_PER_TOKEN = 3.8;

function demoSession(dir) {
  const rows = [];
  let clock = NOW - 95 * 60_000;
  let context = 0; // tokens the next call reads
  let added = 0; // tokens added since the last call
  let n = 0;
  const ts = () => new Date(clock).toISOString();
  const tick = (seconds) => { clock += seconds * 1000; };
  const text = (tokens, fill = 'x') => fill.repeat(Math.round(tokens * CHARS_PER_TOKEN));

  const userSays = (message) => {
    rows.push({ type: 'user', uuid: `u${n++}`, timestamp: ts(), sessionId: SESSION, cwd: '/work/acme-api', message: { role: 'user', content: message } });
    added += Math.ceil(message.length / CHARS_PER_TOKEN);
    tick(2);
  };
  // One model call: `tools` are [name, input, resultTokens].
  const call = ({ thinking = 0, say = '', tools = [], output = 400, expired = false } = {}) => {
    const id = `msg_${String(n++).padStart(3, '0')}`;
    const fresh = context + added;
    const usage = expired
      ? { input_tokens: 3, cache_creation_input_tokens: fresh - 3, cache_read_input_tokens: 0, output_tokens: output }
      : { input_tokens: 3, cache_creation_input_tokens: Math.max(0, added - 3), cache_read_input_tokens: context, output_tokens: output };
    const content = [];
    if (thinking) content.push({ type: 'thinking', thinking: text(thinking, 't') });
    if (say) content.push({ type: 'text', text: say });
    const ids = tools.map((_, i) => `toolu_${id}_${i}`);
    tools.forEach(([name, input], i) => content.push({ type: 'tool_use', id: ids[i], name, input }));
    for (const block of content) {
      rows.push({ type: 'assistant', uuid: `${id}-${rows.length}`, timestamp: ts(), sessionId: SESSION, message: { id, role: 'assistant', model: MODEL, content: [block], usage } });
    }
    context = fresh + thinking + Math.ceil(say.length / CHARS_PER_TOKEN) + tools.length * 60;
    added = 0;
    tick(6);
    tools.forEach(([name, , tokens, extra], i) => {
      rows.push({
        type: 'user', uuid: `r${n++}`, timestamp: ts(), sessionId: SESSION,
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: ids[i], content: text(tokens) }] },
        ...(extra || {})
      });
      added += tokens;
      tick(3);
    });
    tick(8);
  };

  // The system prompt, tools and project memory Claude Code sends first.
  added = 16_800;
  userSays('Add per-customer rate limiting to the orders API. Limits come from the plan; return 429 with Retry-After.');
  call({ thinking: 900, tools: [['Grep', { pattern: 'router\\.(get|post)', path: 'src' }, 1_400], ['Read', { file_path: '/work/acme-api/src/routes/orders.ts' }, 5_200]] });
  call({ thinking: 600, tools: [['Read', { file_path: '/work/acme-api/src/middleware/auth.ts' }, 3_100], ['Read', { file_path: '/work/acme-api/src/plans/catalog.ts' }, 4_600]] });
  call({ thinking: 700, tools: [['Agent', { description: 'Survey existing limiters', subagent_type: 'Explore', prompt: 'Find any rate limiting or throttling already in the repo and how Redis is used.' }, 1_900, { toolUseResult: { agentId: 'a7c1e0f4b2d9e8c6a', status: 'completed' } }]] });
  call({ thinking: 1_100, tools: [['Read', { file_path: '/work/acme-api/src/lib/redis.ts' }, 2_300], ['WebFetch', { url: 'https://datatracker.ietf.org/doc/html/rfc6585' }, 6_800]] });
  call({ thinking: 1_400, output: 2_600, tools: [['Write', { file_path: '/work/acme-api/src/middleware/rate-limit.ts', content: text(1_900, 'c') }, 40]] });
  call({ output: 900, tools: [['Edit', { file_path: '/work/acme-api/src/routes/orders.ts', old_string: 'router.post(', new_string: 'router.post(rateLimit(),' }, 60]] });
  call({ tools: [['Bash', { command: 'pnpm test -- orders', description: 'Run the orders tests' }, 14_500]] });
  call({ thinking: 1_800, output: 700, tools: [['Edit', { file_path: '/work/acme-api/src/middleware/rate-limit.ts', old_string: 'ttl', new_string: 'windowMs' }, 60]] });
  call({ tools: [['Bash', { command: 'pnpm test -- orders', description: 'Run the orders tests' }, 13_800]] });
  call({ say: 'Rate limiting is in: plans set the limit, Redis keeps the window, and the orders routes return 429 with Retry-After.', output: 520 });

  tick(7 * 60); // Away longer than the 5-minute cache.
  userSays('Also cover the webhooks routes, and add tests for the 429 path.');
  call({ expired: true, thinking: 800, tools: [['Read', { file_path: '/work/acme-api/src/routes/webhooks.ts' }, 6_100], ['Grep', { pattern: 'describe\\(', path: 'test' }, 2_200]] });
  call({ output: 1_100, tools: [['Edit', { file_path: '/work/acme-api/src/routes/webhooks.ts', old_string: 'router.post(', new_string: 'router.post(rateLimit({ scope: "webhook" }),' }, 60]] });
  call({ thinking: 1_200, output: 3_400, tools: [['Write', { file_path: '/work/acme-api/test/rate-limit.test.ts', content: text(2_600, 'c') }, 40]] });
  call({ tools: [['Bash', { command: 'pnpm test', description: 'Run the whole suite' }, 24_000]] });
  call({ thinking: 2_100, tools: [['Read', { file_path: '/work/acme-api/test/helpers/clock.ts' }, 2_900], ['Read', { file_path: '/work/acme-api/test/fixtures/plans.json' }, 8_400]] });
  call({ output: 800, tools: [['Edit', { file_path: '/work/acme-api/test/rate-limit.test.ts', old_string: 'Date.now()', new_string: 'clock.now()' }, 60]] });
  call({ tools: [['Bash', { command: 'pnpm test', description: 'Run the whole suite' }, 23_500]] });
  call({ tools: [['Bash', { command: 'pnpm lint && pnpm typecheck', description: 'Lint and typecheck' }, 6_400]] });
  call({ say: 'Webhooks are limited too, and 6 new tests cover the 429 path, Retry-After and plan upgrades.', output: 480 });

  userSays('Run the load test against staging and tell me if the limits hold.');
  call({ thinking: 900, tools: [['Bash', { command: 'k6 run load/orders.js --env TARGET=staging', description: 'Load test the orders API' }, 18_200]] });
  call({ thinking: 1_300, tools: [['Read', { file_path: '/work/acme-api/load/results/summary.json' }, 9_800]] });
  call({ say: 'The limits hold: at 3x the plan rate, 99.2% of excess requests got 429 and p95 latency stayed under 40 ms.', output: 640 });

  // Move the session to end a minute ago.
  const shift = NOW - 60_000 - clock;
  for (const row of rows) row.timestamp = new Date(Date.parse(row.timestamp) + shift).toISOString();

  const file = join(dir, `${SESSION}.jsonl`);
  writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');

  // The Explore subagent's own transcript.
  const children = join(dir, SESSION, 'subagents');
  mkdirSync(children, { recursive: true });
  let childContext = 0;
  const childRows = [{ type: 'user', isSidechain: true, uuid: 'c0', timestamp: new Date(NOW - 90 * 60_000).toISOString(), message: { role: 'user', content: 'Find any rate limiting.' } }];
  [[9_000, 2_000], [2_800, 600], [4_100, 800], [1_500, 900]].forEach(([grow, output], i) => {
    childRows.push({
      type: 'assistant', isSidechain: true, uuid: `c${i + 1}`, timestamp: new Date(NOW - (90 - i) * 60_000).toISOString(),
      message: { id: `child_${i}`, role: 'assistant', model: 'claude-haiku-4-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 3, cache_creation_input_tokens: grow, cache_read_input_tokens: childContext, output_tokens: output } }
    });
    childContext += grow;
  });
  writeFileSync(join(children, 'agent-a7c1e0f4b2d9e8c6a.jsonl'), childRows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  return file;
}

function demoData() {
  const dir = mkdtempSync(join(tmpdir(), 'ci-listing-session-'));
  try {
    const session = parseClaudeFile(demoSession(dir), NOW);
    const quota = normalizeClaudeQuotaResponse({
      five_hour: { utilization: 38, resets_at: new Date(NOW + 2.4 * 3_600_000).toISOString() },
      seven_day: { utilization: 61, resets_at: new Date(NOW + 3.2 * 86_400_000).toISOString() }
    }, NOW);
    const conversationId = `claude|${SESSION}`;
    const snapshot = buildProviderSnapshot(session, conversationId, '', { accountQuota: quota });
    snapshot.title = 'Add per-customer rate limiting to the orders API';
    const minutes = (m) => NOW - m * 60_000;
    const sessions = [
      { id: conversationId, title: 'Add per-customer rate limiting to the orders API', mtimeMs: minutes(1), source: 'claude' },
      { id: 'codex|0193a7b2-demo-0002', title: 'Fix the flaky checkout test on CI', mtimeMs: minutes(14), source: 'codex' },
      { id: 'claude|demo-0003', title: 'Move invoices to the new billing service', mtimeMs: minutes(52), source: 'claude' },
      { id: 'gemini|demo-0004', title: 'Write the migration guide for v3', mtimeMs: minutes(180), source: 'gemini' },
      { id: 'codex|demo-0005', title: 'Profile the search endpoint', mtimeMs: minutes(26 * 60), source: 'codex' }
    ];
    const hostSession = (sessionId, title, agent, ago, messageCount, totalTokens, running = false) =>
      ({ sessionId, title, agent, updatedAt: minutes(ago), messageCount, totalTokens, running });
    const activity = summarizeSessions({
      sessions: [
        hostSession(SESSION, 'Add per-customer rate limiting to the orders API', 'claude', 1, 64, 2_480_000, true),
        hostSession('d2', 'Fix the flaky checkout test on CI', 'codex', 14, 38, 1_920_000, true),
        hostSession('d3', 'Move invoices to the new billing service', 'claude', 52, 112, 5_310_000),
        hostSession('d4', 'Write the migration guide for v3', 'gemini', 180, 24, 760_000),
        hostSession('d5', 'Profile the search endpoint', 'codex', 26 * 60, 51, 2_050_000),
        hostSession('d6', 'Add dark mode to the dashboard', 'claude', 30 * 60, 87, 3_640_000),
        hostSession('d7', 'Upgrade to Node 24', 'opencode', 2 * 24 * 60, 19, 410_000),
        hostSession('d8', 'Triage the Sentry errors from Friday', 'claude', 3 * 24 * 60, 33, 1_180_000)
      ]
    });
    return { conversationId, snapshot, sessions, activity };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- Rendering ----------------------------------------------------------

// Orca's own dark and light palettes, with a real UI font.
const FONT = '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif';
const TOKENS = {
  dark: {
    background: '#0f0f12', foreground: '#e7e7ea', card: '#18181c', 'card-foreground': '#e7e7ea',
    primary: '#8aa4ff', 'primary-foreground': '#0f0f12', secondary: '#24242a', 'secondary-foreground': '#d4d4d8',
    'muted-foreground': '#9d9da6', border: '#2c2c33', input: '#2c2c33', ring: '#8aa4ff', 'font-sans': FONT
  },
  light: {
    background: '#fbfaf8', foreground: '#1c1c20', card: '#ffffff', 'card-foreground': '#1c1c20',
    primary: '#3b5bdb', 'primary-foreground': '#ffffff', secondary: '#efede9', 'secondary-foreground': '#34322e',
    'muted-foreground': '#66625b', border: '#dfdbd3', input: '#dfdbd3', ring: '#3b5bdb', 'font-sans': FONT
  }
};

function serve() {
  const types = { '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript' };
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const path = join(root, normalize(decodeURIComponent(url.pathname).replace(/^\/+/, '')));
    try {
      if (!path.startsWith(root) || !statSync(path).isFile()) throw new Error('not found');
    } catch {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' });
    let body = readFileSync(path);
    const scheme = url.searchParams.get('orca-theme');
    if (extname(path) === '.html' && TOKENS[scheme]) {
      const css = Object.entries(TOKENS[scheme]).map(([name, value]) => `--orca-${name}:${value}`).join(';');
      body = String(body)
        .replace(/<html([^>]*)>/, `<html$1 class="${scheme}">`)
        .replace('<head>', `<head>\n<style id="orca-design-tokens">:root{${css}}</style>`);
    }
    response.end(body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function mockOrca(data) {
  const listeners = new Map();
  window.orca = {
    on(name, fn) {
      listeners.set(name, [...(listeners.get(name) || []), fn]);
      return { dispose() {} };
    },
    plugin: {
      async request(name, input) {
        if (name === 'context.snapshot') return data.snapshot;
        if (name === 'context.focus') return { workspaceId: '', tabId: '', sessionId: '' };
        if (name === 'activity.snapshot') return { ...data.activity, generatedAt: Date.now() };
        if (name === 'context.sessions') {
          const query = String(input?.query || '').toLowerCase();
          return { sessions: data.sessions.filter((s) => s.title.toLowerCase().includes(query)), current: data.conversationId, asOf: Date.now(), hasMore: false };
        }
        throw new Error(`Unexpected request: ${name}`);
      }
    }
  };
}

/** A screenshot down to the last visible element, so short tabs have no empty tail. */
async function shootContent(page, path) {
  const height = await page.evaluate(() => {
    let bottom = 0;
    for (const el of document.body.querySelectorAll('*')) {
      const rect = el.getBoundingClientRect();
      if (rect.width && rect.height && getComputedStyle(el).visibility !== 'hidden') bottom = Math.max(bottom, rect.bottom + window.scrollY);
    }
    return Math.ceil(bottom + 20);
  });
  await page.screenshot({ path, fullPage: true, clip: { x: 0, y: 0, width: page.viewportSize().width, height } });
}

/** CSS px of each README preview: down to the breakdown's end on Overview. */
const PREVIEW_HEIGHT = 560;

/** Screenshots of the panels at Orca's sidebar width, saved as PNGs in shotDir. */
async function shootPanels(browser, base, data) {
  const shots = {};
  for (const theme of ['dark', 'light']) {
    const context = await browser.newContext({ viewport: { width: 440, height: 1000 }, deviceScaleFactor: 2, colorScheme: theme });
    const page = await context.newPage();
    await page.addInitScript(mockOrca, data);
    await page.goto(`${base}/panel/index.html?orca-theme=${theme}&conversationId=${encodeURIComponent(data.conversationId)}`);
    await page.locator('#model-name').waitFor();
    await page.waitForTimeout(600);
    for (const tab of ['overview', 'history', 'cache']) {
      await page.locator(`#tabbtn-${tab}`).click();
      await page.waitForTimeout(500);
      const name = tab === 'overview' ? 'context' : tab;
      const path = join(shotDir, `${name}-${theme}.png`);
      await shootContent(page, path);
      shots[`${name}-${theme}`] = path;
      // The README's previews: each tab, all the same height.
      if (theme === 'dark' && !panelsOnly) {
        mkdirSync(outDir, { recursive: true });
        await page.screenshot({ path: join(outDir, `preview-${tab}.png`), clip: { x: 0, y: 0, width: 440, height: PREVIEW_HEIGHT } });
      }
    }
    {
      const activity = await context.newPage();
      await activity.addInitScript(mockOrca, data);
      await activity.goto(`${base}/panel/activity.html?orca-theme=${theme}`);
      await activity.waitForTimeout(800);
      const path = join(shotDir, `activity-${theme}.png`);
      await shootContent(activity, path);
      shots[`activity-${theme}`] = path;
    }
    await context.close();
  }
  return shots;
}

// ---- Listing images ------------------------------------------------------

const dataUrl = (path) => `data:image/png;base64,${readFileSync(path).toString('base64')}`;

const PALETTE = {
  dark: { bg: '#0b0b0e', glow: 'rgba(90, 120, 255, 0.16)', glow2: 'rgba(34, 211, 238, 0.10)', text: '#f2f2f5', muted: '#a3a3ad', accent: '#8aa4ff', frame: '#2c2c33' },
  light: { bg: '#f4f2ee', glow: 'rgba(59, 91, 219, 0.12)', glow2: 'rgba(14, 165, 233, 0.10)', text: '#18181b', muted: '#5f5b54', accent: '#3b5bdb', frame: '#dcd7cd' }
};

function page({ width, height, theme, body }) {
  const c = PALETTE[theme];
  return `<!doctype html><html><head><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; }
    body { width: ${width}px; height: ${height}px; overflow: hidden; position: relative; font-family: ${FONT};
      color: ${c.text}; background: radial-gradient(900px 600px at 85% 10%, ${c.glow}, transparent 70%),
      radial-gradient(700px 500px at 10% 100%, ${c.glow2}, transparent 70%), ${c.bg};
      -webkit-font-smoothing: antialiased; }
    .kicker { font-size: 15px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: ${c.accent}; }
    h1 { font-size: 40px; line-height: 1.12; letter-spacing: -0.02em; margin: 14px 0 16px; font-weight: 700; }
    p { font-size: 18px; line-height: 1.5; color: ${c.muted}; margin: 0 0 12px; }
    .frame { position: absolute; overflow: hidden; border-radius: 14px; border: 1px solid ${c.frame};
      box-shadow: 0 24px 60px rgba(0, 0, 0, ${theme === 'dark' ? 0.55 : 0.16}); }
    .frame img { display: block; width: 100%; }
    .frame.cut::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0; height: 64px;
      background: linear-gradient(transparent, ${theme === 'dark' ? '#0f0f12' : '#fbfaf8'}); }
  </style></head><body>${body}</body></html>`;
}

const PANEL_WIDTH = 440; // CSS px the panels were captured at, at 2x.

/** Height of a panel capture shown `width` wide. */
function shownHeight(src, width) {
  const png = readFileSync(src);
  return Math.round((png.readUInt32BE(20) / 2) * (width / PANEL_WIDTH));
}

/** A panel in a frame, as tall as its content up to `maxHeight` (cut longer ones with a fade). */
function frame(src, { left, top, width, maxHeight }) {
  const full = shownHeight(src, width);
  const height = Math.min(full, maxHeight);
  return `<div class="frame${full > maxHeight ? ' cut' : ''}" style="left:${left}px;top:${top}px;width:${width}px;height:${height}px"><img src="${dataUrl(src)}" alt=""></div>`;
}

/** Two panels side by side, the pair centred vertically in `height`. */
function framePair([a, b], { left, width, gap, height, margin }) {
  const maxHeight = height - 2 * margin;
  const tallest = Math.min(maxHeight, Math.max(shownHeight(a, width), shownHeight(b, width)));
  const top = Math.round((height - tallest) / 2);
  return frame(a, { left, top, width, maxHeight }) + frame(b, { left: left + width + gap, top, width, maxHeight });
}

async function render(browser, html, { width, height, scale, path, transparent = false }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  const tab = await context.newPage();
  await tab.setContent(html, { waitUntil: 'load' });
  await tab.screenshot({ path, omitBackground: transparent });
  await context.close();
  const kb = Math.round(statSync(path).size / 1024);
  console.log(`${path.slice(root.length)}  ${width * scale}x${height * scale}  ${kb} KB`);
  return kb;
}

async function compose(browser, shots) {
  mkdirSync(outDir, { recursive: true });

  // Icon: a context gauge, filled in the breakdown's colors.
  const arc = (from, to, color) => {
    const r = 74;
    const c = 2 * Math.PI * r;
    return `<circle cx="128" cy="128" r="${r}" fill="none" stroke="${color}" stroke-width="26"
      stroke-dasharray="${(to - from) * c - 6} ${c}" stroke-dashoffset="${-from * c}" transform="rotate(-90 128 128)"/>`;
  };
  const icon = `<!doctype html><html><head><style>html,body{margin:0;background:transparent}</style></head><body>
    <svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1c2240"/><stop offset="1" stop-color="#0c0d14"/></linearGradient></defs>
      <rect width="256" height="256" rx="56" fill="url(#g)"/>
      <circle cx="128" cy="128" r="74" fill="none" stroke="#2a2f45" stroke-width="26"/>
      ${arc(0, 0.38, '#22d3ee')}${arc(0.38, 0.58, '#5b8cff')}${arc(0.58, 0.68, '#34d399')}${arc(0.68, 0.76, '#fb923c')}
      <rect x="121" y="34" width="14" height="40" rx="7" fill="#fbbf24" transform="rotate(${0.85 * 360} 128 128)"/>
    </svg></body></html>`;
  await render(browser, icon, { width: 128, height: 128, scale: 2, path: join(outDir, 'icon.png'), transparent: true });

  // Cover, 1600x1000.
  const cover = page({
    width: 1600, height: 1000, theme: 'dark', body: `
    <div style="position:absolute;left:88px;top:50%;transform:translateY(-50%);width:600px">
      <div class="kicker">Context Intelligence</div>
      <h1 style="font-size:64px">See what fills your agent's context.</h1>
      <p style="font-size:24px">The context window by tool, the calls that filled it, cache drops and quota, for Claude Code, Codex, Gemini CLI and more. On your machine.</p>
    </div>
    ${framePair([shots['context-dark'], shots['history-dark']], { left: 736, width: 400, gap: 28, height: 1000, margin: 64 })}`
  });
  await render(browser, cover, { width: 1600, height: 1000, scale: 1, path: join(outDir, 'cover.png') });

  // Screenshots, 2560x1600.
  const screenshot = (name, theme, kicker, title, text, left, right) => render(browser, page({
    width: 1280, height: 800, theme, body: `
    <div style="position:absolute;left:48px;top:50%;transform:translateY(-50%);width:300px">
      <div class="kicker">${kicker}</div>
      <h1>${title}</h1>
      <p>${text}</p>
    </div>
    ${framePair([left, right], { left: 380, width: 428, gap: 24, height: 800, margin: 32 })}`
  }), { width: 1280, height: 800, scale: 2, path: join(outDir, `screenshot-${name}.png`) });

  await screenshot('overview', 'dark', 'Overview', 'What fills the context window',
    'The context split into system prompt, files, terminal output, thinking and more, with an alert before the agent compacts.',
    shots['context-dark'], shots['history-dark']);
  await screenshot('cache', 'dark', 'History and cache', 'The calls that cost you',
    'Each call charted, the biggest tool results, and how long the provider’s cache stays warm.',
    shots['history-dark'], shots['cache-dark']);
  await screenshot('light', 'light', 'Every agent', 'Follows the tab you focus',
    'Switch agent tabs in Orca and the panel follows. The Activity panel totals every session on your machine.',
    shots['context-light'], shots['activity-light']);
}

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
try {
  const data = demoData();
  const shots = await shootPanels(browser, base, data);
  console.log(shots);
  if (!panelsOnly) await compose(browser, shots);
} finally {
  await browser.close();
  server.close();
}
