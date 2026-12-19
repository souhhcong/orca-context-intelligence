// Which agent tab is focused in Orca. The plugin API names the focused
// workspace but not the tab inside it, so this reads the tab state Orca
// saves (it does on every focus change, within about a second):
//
//   <userData>/orca-profile-index.json        activeProfileId
//   <userData>/profiles/<id>/profile-state.db workspaceSession parts:
//     activeGroupIdByWorktree[wt], tabGroups[wt] (activeTabId),
//     unifiedTabs[wt] (contentType, entityId, agentSessionAgent, lastFocusedAt);
//     worktreeMeta[wt].instanceId (the id in the plugin's workspaceId)
//   <userData>/agent-session-domain.db        agent_session_records:
//     session_id (a chat tab's entityId) -> adopted_native_id (the agent's
//     own session id, as its transcript names it)
//
// None of this is a public API: any read that fails or finds an unexpected
// shape yields null, and the caller falls back to the freshest transcript.
// Only ids are read, never tab labels or chat content.

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';

const require = createRequire(import.meta.url);
let DatabaseSync = null;

export function orcaUserDataDir({ home = homedir(), platform = process.platform, env = process.env } = {}) {
  if (env.ORCA_USER_DATA_PATH) return env.ORCA_USER_DATA_PATH;
  // Joined the way the given platform writes paths, not the one this runs on.
  if (platform === 'win32') return win32.join(env.APPDATA || win32.join(home, 'AppData', 'Roaming'), 'orca');
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support', 'orca');
  return posix.join(env.XDG_CONFIG_HOME || posix.join(home, '.config'), 'orca');
}

function withDatabase(path, read) {
  if (!existsSync(path)) return null;
  DatabaseSync ??= require('node:sqlite').DatabaseSync;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 200 });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function activeProfileId(userDataDir) {
  try {
    const index = JSON.parse(readFileSync(join(userDataDir, 'orca-profile-index.json'), 'utf8'));
    if (typeof index?.activeProfileId === 'string' && /^[\w.-]+$/.test(index.activeProfileId)) return index.activeProfileId;
  } catch {
    // No index (an older Orca): the default profile.
  }
  return 'local-default';
}

function sessionPart(db, ...key) {
  const row = db
    .prepare("SELECT payload FROM profile_state_document_parts WHERE domain = 'workspaceSession' AND part_key = ?")
    .get(JSON.stringify(key));
  return row ? JSON.parse(row.payload) : null;
}

/**
 * The saved worktree id for the plugin's workspaceId
 * (`identity:wt2:<host>:<instanceId>`), else Orca's last active worktree.
 */
function resolveWorktreeId(db, workspaceId) {
  if (typeof workspaceId === 'string' && workspaceId.includes('::')) return workspaceId;
  const instanceId = typeof workspaceId === 'string' ? workspaceId.split(':').at(-1) : '';
  if (instanceId) {
    const row = db
      .prepare("SELECT part_key FROM profile_state_document_parts WHERE domain = 'worktreeMeta' AND json_valid(payload) AND json_extract(payload, '$.instanceId') = ?")
      .get(instanceId);
    const key = row ? JSON.parse(row.part_key) : null;
    if (Array.isArray(key) && typeof key[0] === 'string') return key[0];
  }
  const active = sessionPart(db, 'activeWorktreeId');
  return typeof active === 'string' ? active : '';
}

/**
 * The agent tab to follow in one worktree's saved tabs: the focused tab if
 * it is an agent chat; for an editor or browser tab, the agent chat focused
 * before it. A terminal tab yields null (which agent runs in it is not
 * saved here), as does a tab Orca has no agent chat for.
 */
export function pickFocusedAgentTab({ tabs, groups, activeGroupId }) {
  if (!Array.isArray(tabs)) return null;
  const group = Array.isArray(groups) ? groups.find((entry) => entry?.id === activeGroupId) || groups[0] : null;
  const active = tabs.find((tab) => tab?.id === group?.activeTabId);
  const byFocus = [...tabs].sort((a, b) => (Number(b?.lastFocusedAt) || 0) - (Number(a?.lastFocusedAt) || 0));
  for (const tab of active ? [active, ...byFocus] : byFocus) {
    if (tab?.contentType === 'agent-session') return typeof tab.entityId === 'string' ? tab : null;
    if (tab?.contentType === 'terminal') return null;
  }
  return null;
}

/**
 * The agent session behind the focused Orca tab, as
 * `{ sessionId, agent, tabId, worktreeId }`, or null when it cannot be told.
 */
export function readOrcaFocus({ workspaceId = '', userDataDir = orcaUserDataDir() } = {}) {
  try {
    const profileDb = join(userDataDir, 'profiles', activeProfileId(userDataDir), 'profile-state.db');
    const tab = withDatabase(profileDb, (db) => {
      const worktreeId = resolveWorktreeId(db, workspaceId);
      if (!worktreeId) return null;
      const picked = pickFocusedAgentTab({
        tabs: sessionPart(db, 'unifiedTabs', worktreeId),
        groups: sessionPart(db, 'tabGroups', worktreeId),
        activeGroupId: sessionPart(db, 'activeGroupIdByWorktree', worktreeId)
      });
      return picked ? { ...picked, worktreeId } : null;
    });
    if (!tab) return null;
    const sessionId = withDatabase(join(userDataDir, 'agent-session-domain.db'), (db) => {
      const row = db.prepare('SELECT adopted_native_id AS id FROM agent_session_records WHERE session_id = ?').get(tab.entityId);
      return typeof row?.id === 'string' ? row.id : '';
    });
    if (!sessionId) return null;
    return {
      sessionId,
      agent: typeof tab.agentSessionAgent === 'string' ? tab.agentSessionAgent : '',
      tabId: tab.id,
      worktreeId: tab.worktreeId
    };
  } catch {
    return null;
  }
}
