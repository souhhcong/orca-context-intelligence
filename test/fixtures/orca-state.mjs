// Orca's saved tab state (profile-state.db) and chat records
// (agent-session-domain.db), shaped as Orca 1.4.314 writes them, for
// worker/orca-focus.mjs.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const WT = 'repo-1::/work/demo';
export const OTHER_WT = 'repo-1::/work/other';
export const GROUP = 'group-1';
export const CODEX_TAB = { id: 'structured-agent-session-codex-entity', entityId: 'codex-entity', groupId: GROUP, worktreeId: WT, contentType: 'agent-session', agentSessionAgent: 'codex', label: 'secret title', lastFocusedAt: 1000 };
export const CLAUDE_TAB = { id: 'structured-agent-session-claude-entity', entityId: 'claude-entity', groupId: GROUP, worktreeId: WT, contentType: 'agent-session', agentSessionAgent: 'claude', label: 'secret title', lastFocusedAt: 2000 };
export const EDITOR_TAB = { id: 'editor-1', entityId: '/work/demo/a.ts', groupId: GROUP, worktreeId: WT, contentType: 'editor', lastFocusedAt: 3000 };
export const TERMINAL_TAB = { id: 'term-tab', entityId: 'term-tab', groupId: GROUP, worktreeId: WT, contentType: 'terminal', lastFocusedAt: 2500 };

/**
 * A fake Orca data folder (removed after `t`). Chat records map the Codex tab
 * to `nativeIds.codex` and the Claude tab to `nativeIds.claude`.
 */
export function orcaData(t, { activeTabId, tabs = [CODEX_TAB, CLAUDE_TAB, EDITOR_TAB], profile = 'local-default', activeWorktreeId = WT, records = true, nativeIds = { codex: 'codex-native', claude: 'claude-native' } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-orca-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'orca-profile-index.json'), JSON.stringify({ schemaVersion: 1, activeProfileId: profile, profiles: [{ id: profile, email: 'not-read@example.com' }] }));
  mkdirSync(join(dir, 'profiles', profile), { recursive: true });

  const state = new DatabaseSync(join(dir, 'profiles', profile, 'profile-state.db'));
  state.exec(`CREATE TABLE profile_state_document_parts (
    domain TEXT NOT NULL, part_key TEXT NOT NULL, ordinal INTEGER NOT NULL,
    payload TEXT NOT NULL, content_hash TEXT NOT NULL, PRIMARY KEY (domain, part_key))`);
  const put = state.prepare('INSERT INTO profile_state_document_parts VALUES (?, ?, ?, ?, ?)');
  let ordinal = 0;
  const part = (domain, key, value) => put.run(domain, JSON.stringify(key), ordinal++, JSON.stringify(value), 'h');
  part('workspaceSession', ['activeWorktreeId'], activeWorktreeId);
  part('workspaceSession', ['activeGroupIdByWorktree', WT], GROUP);
  part('workspaceSession', ['tabGroups', WT], [{ id: GROUP, worktreeId: WT, activeTabId, tabOrder: tabs.map((tab) => tab.id), recentTabIds: [] }]);
  part('workspaceSession', ['unifiedTabs', WT], tabs);
  part('worktreeMeta', [WT], { instanceId: 'inst-demo', displayName: 'Demo' });
  part('worktreeMeta', [OTHER_WT], { instanceId: 'inst-other', displayName: 'Other' });
  state.close();

  const sessions = new DatabaseSync(join(dir, 'agent-session-domain.db'));
  sessions.exec(`CREATE TABLE agent_session_records (
    session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL,
    adopted_native_id TEXT GENERATED ALWAYS AS (
      CASE WHEN json_valid(record_json) THEN COALESCE(
        json_extract(record_json,'$.providerHandleChain[#-1].handle.nativeId'),
        json_extract(record_json,'$.providerHandleChain[#-1].handle.sessionId'),
        json_extract(record_json,'$.providerHandleChain[#-1].handle.threadId')) END
    ) VIRTUAL)`);
  if (records) {
    const add = sessions.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)');
    add.run('codex-entity', JSON.stringify({ providerHandleChain: [{ handle: { threadId: nativeIds.codex } }] }));
    add.run('claude-entity', JSON.stringify({ providerHandleChain: [{ handle: { nativeId: 'claude-old' } }, { handle: { sessionId: nativeIds.claude } }] }));
  }
  sessions.close();
  return dir;
}
