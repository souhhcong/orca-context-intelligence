import { test, expect } from '@playwright/test';
import { buildProviderSnapshot } from '../worker/telemetry.mjs';
import { ORCA_TOKENS, orcaTokenCss } from './panel-server.mjs';

const models = [
  { source: 'claude', model: 'claude-sonnet-4-5', expected: 'Auto (200K)' },
  { source: 'gemini', model: 'gemini-2.5-pro', expected: 'Auto (1M)' },
  { source: 'codex', model: 'gpt-5-codex', expected: 'Auto (400K)' },
  { source: 'codex', model: 'gpt-4.1', expected: 'Auto (1M)' }
];

function fixture({ source, model }) {
  const sessionId = `playwright-${source}-${model}`;
  const now = Date.now();
  const conversationId = `${source}|${sessionId}`;
  const snapshot = buildProviderSnapshot({
    source,
    sessionId,
    model,
    updatedAt: now,
    turnCount: 1,
    latestContext: { input: 120, cached: 0, cacheWrite: 0 },
    latestTurn: { input: 120, cached: 0, cacheWrite: 0, output: 32 },
    turns: [{
      turnIndex: 1,
      startedAt: now,
      model,
      input: 120,
      cached: 0,
      cacheWrite: 0,
      output: 32,
      endContextMeasured: true
    }]
  }, conversationId);

  return {
    conversationId,
    snapshot,
    sessions: [{
      id: conversationId,
      title: 'Playwright session',
      mtimeMs: now,
      source
    }]
  };
}

/**
 * Open the Context panel as Orca serves it: its theme tokens on the page
 * (see panel-server.mjs) and a window.orca whose `on` keeps the handlers, so
 * a test can fire host events with `window.__orcaEmit(name, payload)`.
 * `data.sessions`/`data.snapshots` stand in for the worker; a test can move
 * the host's current session with `window.__orcaHost.current = id`, and the
 * focused agent tab (what context.focus reports) with `__orcaHost.focus`.
 */
async function openPanel(page, data, { theme = 'dark', pinUrl = true } = {}) {
  await page.addInitScript((value) => {
    const listeners = new Map();
    window.__orcaHost = { current: value.conversationId };
    window.__orcaEmit = (name, payload) => (listeners.get(name) || []).forEach((fn) => fn(payload));
    window.orca = {
      on(name, fn) {
        listeners.set(name, [...(listeners.get(name) || []), fn]);
        return { dispose() {} };
      },
      plugin: {
        async request(name, input) {
          if (name === 'context.snapshot') {
            return (value.snapshots || {})[input?.conversationId] || value.snapshot;
          }
          if (name === 'context.focus') {
            return window.__orcaHost.focus || { workspaceId: '', tabId: '', sessionId: '' };
          }
          if (name === 'context.sessions') {
            if (value.sessionsDelayMs) await new Promise((resolve) => setTimeout(resolve, value.sessionsDelayMs));
            const query = String(input?.query || '').toLowerCase();
            return {
              sessions: value.sessions.filter((session) => session.title.toLowerCase().includes(query)),
              current: window.__orcaHost.current,
              asOf: Date.now(),
              hasMore: false
            };
          }
          if (name === 'context.updateStatus' && value.update) return value.update;
          if (name === 'context.update' && value.update) {
            (window.__orcaHost.updates ||= []).push(input);
            return { ...value.update, ...value.updateResult };
          }
          throw new Error(`Unexpected Orca plugin request: ${name}`);
        }
      }
    };
  }, data);

  const query = new URLSearchParams({ 'orca-theme': theme });
  if (pinUrl) query.set('conversationId', data.conversationId);
  await page.goto(`/panel/index.html?${query}`);
  await expect(page.locator('#model-name')).toHaveText(data.snapshot.modelName);
}

const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const bodyStyle = (page, prop) => page.evaluate((p) => getComputedStyle(document.body)[p], prop);

for (const model of models) {
  test(`shows the model-specific Auto limit for ${model.model}`, async ({ page }) => {
    await openPanel(page, fixture(model));

    await page.locator('#limit-btn').click();
    const menu = page.locator('#limit-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitemradio', { name: model.expected })).toBeVisible();
    await expect(menu.getByRole('menuitemradio', { name: model.expected })).toHaveClass(/active/);
  });
}

test('dark dropdowns render with dark colors and remain usable at mobile width', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openPanel(page, fixture(models[0]));

  await page.locator('#limit-btn').click();
  const limitMenu = page.locator('#limit-menu');
  await expect(limitMenu).toBeVisible();
  await expect.poll(() => limitMenu.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(37, 37, 43)');
  await expect.poll(() => limitMenu.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(230, 230, 234)');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.getByRole('menuitemradio', { name: '400K', exact: true }).click();
  await expect(limitMenu).toBeHidden();
  await expect(page.locator('#limit-btn')).toHaveText('400K');

  await page.locator('#session-btn').click();
  const sessionMenu = page.locator('#session-menu');
  await expect(sessionMenu).toBeVisible();
  await expect.poll(() => sessionMenu.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(37, 37, 43)');
  await expect.poll(() => sessionMenu.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(230, 230, 234)');
  await expect.poll(() => page.locator('#session-search').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(14, 14, 16)');

  await page.getByRole('searchbox', { name: 'Search sessions by title or id' }).fill('playwright');
  await expect(page.locator('#session-list .session-opt[data-session^="claude|"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('uses the app font and theme colors Orca hands the panel', async ({ page }) => {
  await openPanel(page, fixture(models[0]), { theme: 'light' });
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  await expect.poll(() => bodyStyle(page, 'fontFamily')).toContain('Orca Test Sans');
  await expect.poll(() => bodyStyle(page, 'backgroundColor')).toBe(rgb(ORCA_TOKENS.light.background));
  await expect.poll(() => bodyStyle(page, 'color')).toBe(rgb(ORCA_TOKENS.light.foreground));
});

test('follows a theme switch in Orca without reloading', async ({ page }) => {
  await openPanel(page, fixture(models[0]), { theme: 'dark' });
  await expect.poll(() => bodyStyle(page, 'backgroundColor')).toBe(rgb(ORCA_TOKENS.dark.background));

  // What Orca's frame script does on a theme change.
  await page.evaluate((tokens) => {
    document.documentElement.classList.remove('dark');
    document.documentElement.classList.add('light');
    document.getElementById('orca-design-tokens').textContent = `:root{${tokens}}`;
  }, orcaTokenCss('light'));

  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
  await expect.poll(() => bodyStyle(page, 'backgroundColor')).toBe(rgb(ORCA_TOKENS.light.background));
});

test('switching panel tabs keeps the tracked session', async ({ page }) => {
  const data = fixture(models[0]);
  await openPanel(page, data, { pinUrl: false });
  await expect(page.locator('#session-kind')).toHaveText('Current');
  for (const tab of ['history', 'cache', 'settings', 'overview']) {
    await page.locator(`#tabbtn-${tab}`).click();
    await expect.poll(() => page.evaluate(() => state.resolvedConvId)).toBe(data.conversationId);
  }
  await expect(page.locator('#session-label')).toHaveText('Playwright session');
});

test('draws provider usage against the context window, not as a full bar', async ({ page }) => {
  // 120 tokens of a 400K window: the bar is all but empty, the rest free.
  await openPanel(page, fixture(models[2]));
  const segs = page.locator('#seg-bar .seg');
  await expect(segs).toHaveCount(1);
  const filled = await page.evaluate(() => {
    const bar = document.getElementById('seg-bar').getBoundingClientRect().width;
    const seg = document.querySelector('#seg-bar .seg').getBoundingClientRect().width;
    return seg / bar;
  });
  expect(filled).toBeLessThan(0.01);
  await expect(page.locator('#breakdown .bd-row-free')).toBeVisible();
  await expect(page.locator('#used-pct')).toHaveText('0% used');
});

test('follows the session of the workspace focused in Orca', async ({ page }) => {
  const first = fixture(models[0]);
  const second = fixture(models[2]);
  second.sessions[0].title = 'Other workspace session';
  const data = {
    ...first,
    sessions: [...first.sessions, ...second.sessions],
    snapshots: { [first.conversationId]: first.snapshot, [second.conversationId]: second.snapshot }
  };
  await openPanel(page, data, { pinUrl: false });
  await expect(page.locator('#session-label')).toHaveText('Playwright session');

  // Another tab is focused: Orca reports it and the worker names its session.
  await page.evaluate((id) => {
    window.__orcaHost.current = id;
    window.__orcaEmit('workspace.changed', { context: null });
  }, second.conversationId);

  await expect(page.locator('#model-name')).toHaveText(second.snapshot.modelName);
  await expect(page.locator('#session-label')).toHaveText('Other workspace session');
  await expect(page.locator('#session-kind')).toHaveText('Current');

  // A session picked in the menu stays put when the focus moves again.
  await page.locator('#session-btn').click();
  await page.locator(`#session-list .session-opt[data-session="${first.conversationId}"]`).click();
  await expect(page.locator('#session-kind')).toHaveText('Pinned');
  await page.evaluate((id) => {
    window.__orcaHost.current = id;
    window.__orcaEmit('workspace.changed', { context: null });
  }, second.conversationId);
  await page.waitForTimeout(300);
  await expect(page.locator('#model-name')).toHaveText(first.snapshot.modelName);
});

test('follows a switch between two agent tabs of one workspace', async ({ page }) => {
  const first = fixture(models[0]);
  const second = fixture(models[2]);
  second.sessions[0].title = 'Codex tab';
  const data = {
    ...first,
    sessions: [...first.sessions, ...second.sessions],
    snapshots: { [first.conversationId]: first.snapshot, [second.conversationId]: second.snapshot }
  };
  await openPanel(page, data, { pinUrl: false });
  await page.evaluate(() => { window.__orcaHost.focus = { workspaceId: 'ws', tabId: 'tab-claude', sessionId: 'a' }; });
  await page.waitForTimeout(1200);

  // No Orca event: only the focused tab changes (and with it the worker's pick).
  await page.evaluate((id) => {
    window.__orcaHost.current = id;
    window.__orcaHost.focus = { workspaceId: 'ws', tabId: 'tab-codex', sessionId: 'b' };
  }, second.conversationId);
  // Well inside the 5 s session timer: the focus check did it.
  await expect(page.locator('#model-name')).toHaveText(second.snapshot.modelName, { timeout: 2500 });
  await expect(page.locator('#session-label')).toHaveText('Codex tab');
});


const UPDATE_STATUS = {
  current: '0.3.1', latest: '0.3.2', checkedAtMs: 1, error: null, updateAvailable: true,
  pluginKey: 'souhhcong.context-intelligence', source: 'git', canUpdate: true, reason: null, updating: false, lastUpdate: null
};

test('Update runs orca plugin update for the offered release', async ({ page }) => {
  await openPanel(page, { ...fixture(models[0]), update: UPDATE_STATUS, updateResult: { ok: true, current: '0.3.2' } });
  const banner = page.locator('#update-banner');
  await expect(banner).toBeVisible();
  await expect(page.locator('#update-banner-text')).toContainText('0.3.2');
  await expect(page.locator('#update-btn')).toHaveAttribute('title', /orca plugin update/);
  await page.locator('#update-btn').click();
  await expect(page.locator('#update-banner-text')).toContainText('Updated to v0.3.2');
  expect(await page.evaluate(() => window.__orcaHost.updates)).toEqual([{ expected: '0.3.2' }]);
});

test('an update that needs approval shows the command instead of approving it', async ({ page }) => {
  const command = 'orca plugin update souhhcong.context-intelligence --approve ap1-abc';
  await openPanel(page, {
    ...fixture(models[0]),
    update: UPDATE_STATUS,
    updateResult: { ok: false, approveCommand: command, error: `This update asks for more access, so Orca wants your approval. Review it, then run: ${command}` }
  });
  await page.locator('#update-btn').click();
  await expect(page.locator('#update-banner-text')).toContainText(command);
  await expect(page.locator('#update-btn')).toBeHidden();
  await page.locator('#tabbtn-settings').click();
  await expect(page.locator('#sec-updates')).toBeVisible();
  await expect(page.locator('#update-check')).toBeChecked();
});

test('a worker still reading logs shows waiting, not "no logs found"', async ({ page }) => {
  await page.addInitScript(() => {
    // What the empty state says while the session list is slow to answer.
    window.__emptyTitles = [];
    setInterval(() => {
      const el = document.getElementById('empty-title');
      if (el && !document.getElementById('empty-state').classList.contains('hidden')) window.__emptyTitles.push(el.textContent);
    }, 20);
  });
  await openPanel(page, { ...fixture(models[0]), sessionsDelayMs: 1500 }, { pinUrl: false });
  const seen = await page.evaluate(() => window.__emptyTitles);
  expect(seen).toContain('Waiting for session data…');
  expect(seen).not.toContain('No supported session logs found');
});
