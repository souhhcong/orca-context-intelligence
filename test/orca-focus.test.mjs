// The focused agent tab, read from Orca's saved state (worker/orca-focus.mjs).
// The fixture mirrors the tables and parts Orca 1.4.314 writes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orcaUserDataDir, pickFocusedAgentTab, readOrcaFocus } from '../worker/orca-focus.mjs';
import { CLAUDE_TAB, CODEX_TAB, EDITOR_TAB, TERMINAL_TAB, WT, orcaData } from './fixtures/orca-state.mjs';

test('names the agent session of the focused chat tab', (t) => {
  const userDataDir = orcaData(t, { activeTabId: CODEX_TAB.id });
  assert.deepEqual(readOrcaFocus({ workspaceId: 'identity:wt2:local:inst-demo', userDataDir }), {
    sessionId: 'codex-native', agent: 'codex', tabId: CODEX_TAB.id, worktreeId: WT
  });
  const switched = orcaData(t, { activeTabId: CLAUDE_TAB.id });
  assert.equal(readOrcaFocus({ workspaceId: 'identity:wt2:local:inst-demo', userDataDir: switched })?.sessionId, 'claude-native');
});

test('keeps the last agent chat while an editor tab is focused', (t) => {
  const userDataDir = orcaData(t, { activeTabId: EDITOR_TAB.id });
  assert.equal(readOrcaFocus({ workspaceId: 'identity:wt2:local:inst-demo', userDataDir })?.sessionId, 'claude-native');
});

test('gives up on terminal tabs, whose agent is not saved there', (t) => {
  const tabs = [CODEX_TAB, CLAUDE_TAB, TERMINAL_TAB];
  assert.equal(readOrcaFocus({ workspaceId: 'identity:wt2:local:inst-demo', userDataDir: orcaData(t, { activeTabId: TERMINAL_TAB.id, tabs }) }), null);
  // An editor focused after the terminal: the terminal was the last agent-ish tab.
  assert.equal(readOrcaFocus({ workspaceId: 'identity:wt2:local:inst-demo', userDataDir: orcaData(t, { activeTabId: EDITOR_TAB.id, tabs: [...tabs, EDITOR_TAB] }) }), null);
});

test('finds the worktree from the plugin workspace id, a worktree id, or Orca\'s active one', (t) => {
  const userDataDir = orcaData(t, { activeTabId: CODEX_TAB.id });
  assert.equal(readOrcaFocus({ workspaceId: WT, userDataDir })?.sessionId, 'codex-native');
  assert.equal(readOrcaFocus({ userDataDir })?.sessionId, 'codex-native');
  // A workspace without saved tabs is not mistaken for the active one.
  assert.equal(readOrcaFocus({ workspaceId: 'identity:wt2:local:inst-other', userDataDir }), null);
});

test('returns null when the state is missing or not as expected', (t) => {
  assert.equal(readOrcaFocus({ userDataDir: join(tmpdir(), 'ci-no-orca-here') }), null);
  assert.equal(readOrcaFocus({ userDataDir: orcaData(t, { activeTabId: CODEX_TAB.id, records: false }) }), null);
  const broken = orcaData(t, { activeTabId: CODEX_TAB.id });
  const db = new DatabaseSync(join(broken, 'profiles', 'local-default', 'profile-state.db'));
  db.prepare("UPDATE profile_state_document_parts SET payload = 'not json' WHERE part_key = ?").run(JSON.stringify(['unifiedTabs', WT]));
  db.close();
  assert.equal(readOrcaFocus({ userDataDir: broken }), null);
  const otherSchema = mkdtempSync(join(tmpdir(), 'ci-orca-schema-'));
  t.after(() => rmSync(otherSchema, { recursive: true, force: true }));
  mkdirSync(join(otherSchema, 'profiles', 'local-default'), { recursive: true });
  const renamed = new DatabaseSync(join(otherSchema, 'profiles', 'local-default', 'profile-state.db'));
  renamed.exec('CREATE TABLE renamed (x)');
  renamed.close();
  assert.equal(readOrcaFocus({ userDataDir: otherSchema }), null);
});

test('reads the active profile', (t) => {
  const userDataDir = orcaData(t, { activeTabId: CODEX_TAB.id, profile: 'work' });
  assert.equal(readOrcaFocus({ userDataDir })?.sessionId, 'codex-native');
});

test('picks the focused tab of the active group', () => {
  const groups = [
    { id: 'left', activeTabId: CODEX_TAB.id },
    { id: 'right', activeTabId: CLAUDE_TAB.id }
  ];
  assert.equal(pickFocusedAgentTab({ tabs: [CODEX_TAB, CLAUDE_TAB], groups, activeGroupId: 'left' })?.entityId, 'codex-entity');
  assert.equal(pickFocusedAgentTab({ tabs: [CODEX_TAB, CLAUDE_TAB], groups, activeGroupId: 'right' })?.entityId, 'claude-entity');
  assert.equal(pickFocusedAgentTab({ tabs: null, groups, activeGroupId: 'left' }), null);
});

test('finds Orca\'s data folder on each platform', () => {
  assert.equal(orcaUserDataDir({ env: { ORCA_USER_DATA_PATH: '/custom/orca' } }), '/custom/orca');
  assert.equal(orcaUserDataDir({ home: '/Users/u', platform: 'darwin', env: {} }), '/Users/u/Library/Application Support/orca');
  assert.equal(orcaUserDataDir({ home: '/home/u', platform: 'linux', env: {} }), '/home/u/.config/orca');
  assert.equal(orcaUserDataDir({ home: '/home/u', platform: 'linux', env: { XDG_CONFIG_HOME: '/x' } }), '/x/orca');
  assert.equal(orcaUserDataDir({ home: 'C:\\Users\\u', platform: 'win32', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } }), 'C:\\Users\\u\\AppData\\Roaming\\orca');
});
