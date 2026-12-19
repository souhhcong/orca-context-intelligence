import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(root, 'panel/styles.css'), 'utf8');
const compactionUi = readFileSync(join(root, 'panel/ui/compaction.js'), 'utf8');

function rule(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `CSS rule found for ${selector}`);
  return match[1];
}

function limitMenu() {
  const options = [128_000, 200_000, 400_000, 1_000_000].map((limit) => ({
    dataset: { limit: String(limit) },
    classList: {
      active: false,
      toggle(name, active) {
        if (name === 'active') this.active = active;
      }
    }
  }));
  options.unshift({
    dataset: { limit: 'auto' },
    classList: {
      active: false,
      toggle(name, active) {
        if (name === 'active') this.active = active;
      }
    }
  });
  return {
    options,
    querySelectorAll: () => options
  };
}

test('dark dropdown surfaces use dark Orca theme tokens', () => {
  const darkTheme = rule(css, ':root[data-theme="dark"]');
  assert.match(darkTheme, /--cm-card:\s*var\(--orca-surface,\s*#18181b\)/);
  assert.match(darkTheme, /--cm-fg:\s*var\(--orca-foreground,\s*#f4f4f5\)/);

  for (const selector of ['.limit-menu', '.session-menu']) {
    const menu = rule(css, selector);
    assert.match(menu, /color-scheme:\s*inherit/);
    assert.match(menu, /background-color:\s*var\(--cm-card\)/);
    assert.match(menu, /color:\s*var\(--cm-fg\)/);
  }
  assert.match(rule(css, '.limit-opt'), /color:\s*var\(--cm-fg-2\)/);
  assert.match(rule(css, '.session-opt'), /color:\s*var\(--cm-fg-2\)/);
});

test('context limit dropdown labels Auto with the active model default', () => {
  const menu = limitMenu();
  const state = { limitSetting: 'auto' };
  const context = {
    $: (id) => {
      assert.equal(id, 'limit-menu');
      return menu;
    },
    state,
    resolveAutoLimit: (snapshot) => snapshot.modelContextLimit,
    fmtLimit: (tokens) => tokens >= 1_000_000 ? `${tokens / 1_000_000}M` : `${tokens / 1_000}K`,
    autoLimitText: (_snapshot, limit) => `Auto (${limit})`
  };
  vm.runInNewContext(compactionUi, context, { filename: 'panel/ui/compaction.js' });

  for (const [model, limit, label] of [
    ['claude-sonnet-4-5', 200_000, 'Auto (200K)'],
    ['gemini-2.5-pro', 1_000_000, 'Auto (1M)'],
    ['gpt-5-codex', 400_000, 'Auto (400K)']
  ]) {
    context.updateLimitMenuUI({ modelName: model, modelContextLimit: limit });
    assert.equal(menu.options[0].textContent, label, model);
    assert.equal(menu.options[0].classList.active, true, model);
  }
});

test('every element id the panel scripts look up exists in the page', () => {
  const html = readFileSync(join(root, 'panel/index.html'), 'utf8');
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const scripts = ['boot', 'cache', 'cards', 'chart-hover', 'compaction', 'core', 'history-chart', 'render', 'sections', 'sessions', 'survival-chart']
    .map((name) => readFileSync(join(root, `panel/ui/${name}.js`), 'utf8'));
  // Ids the scripts create themselves.
  for (const source of scripts) {
    for (const m of source.matchAll(/setAttribute\('id',\s*'([^']+)'\)/g)) ids.add(m[1]);
  }
  const missing = new Set();
  for (const source of scripts) {
    for (const m of source.matchAll(/\$\('([^']+)'\)|getElementById\('([^']+)'\)/g)) {
      const id = m[1] || m[2];
      if (!ids.has(id)) missing.add(id);
    }
  }
  // A missing id makes `$()` return null; optional chaining then skips the
  // update silently (the hogs section could never be hidden).
  assert.deepEqual([...missing], []);
});
