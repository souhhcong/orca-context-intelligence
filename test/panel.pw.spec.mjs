import { test, expect } from '@playwright/test';
import { buildProviderSnapshot } from '../worker/telemetry.mjs';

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

async function openPanel(page, data) {
  await page.addInitScript((value) => {
    window.orca = {
      plugin: {
        async request(name, input) {
          if (name === 'context.snapshot') return value.snapshot;
          if (name === 'context.sessions') {
            const query = String(input?.query || '').toLowerCase();
            return {
              sessions: value.sessions.filter((session) => session.title.toLowerCase().includes(query)),
              current: value.conversationId,
              asOf: Date.now(),
              hasMore: false
            };
          }
          throw new Error(`Unexpected Orca plugin request: ${name}`);
        }
      }
    };

    const applyDarkTheme = () => {
      const root = document.documentElement;
      if (!root) return;
      root.setAttribute('data-theme', 'dark');
      root.style.setProperty('--orca-background', '#0e0e10');
      root.style.setProperty('--orca-surface', '#25252b');
      root.style.setProperty('--orca-foreground', '#e6e6ea');
    };
    if (document.documentElement) applyDarkTheme();
    else document.addEventListener('DOMContentLoaded', applyDarkTheme, { once: true });
  }, data);

  await page.goto(`/panel/index.html?conversationId=${encodeURIComponent(data.conversationId)}`);
  await expect(page.locator('#model-name')).toHaveText(data.snapshot.modelName);
}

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
