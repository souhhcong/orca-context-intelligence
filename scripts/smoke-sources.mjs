#!/usr/bin/env node
// Checks the agent logs on this machine the way the panel reads them: every
// session listed, and the newest few per source opened and held to the
// snapshot invariants (test/invariants.mjs). Prints sources, counts, short
// session ids and problems; never titles or conversation content.
//
//   node scripts/smoke-sources.mjs              newest 10 sessions per source
//   node scripts/smoke-sources.mjs --per 50     newest 50 per source
//   node scripts/smoke-sources.mjs --source codex
//
// Exits 1 when a checked session has a problem.

import { listTelemetrySessions, readTelemetrySnapshot } from '../worker/telemetry.mjs';
import { SOURCE_LABELS } from '../vendor/orca-turn-metrics/src/protocol.ts';
import { snapshotProblems } from '../test/invariants.mjs';

function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const perSource = Math.max(1, Number(option('per', 10)) || 10);
const onlySource = option('source', '');

/** Every listed session, newest first, page by page. */
function allSessions() {
  const out = [];
  let cursor = '';
  for (;;) {
    const page = listTelemetrySessions({ limit: 100, cursor });
    out.push(...page.sessions);
    if (!page.hasMore || !page.sessions.length) return out;
    const last = page.sessions.at(-1);
    cursor = `${last.mtimeMs}:${last.id}`;
  }
}

const shortId = (id) => decodeURIComponent(id.slice(id.indexOf('|') + 1)).slice(0, 8);

const bySource = new Map(Object.keys(SOURCE_LABELS).map((source) => [source, []]));
for (const session of allSessions()) {
  const source = session.id.slice(0, session.id.indexOf('|'));
  if (!bySource.has(source)) bySource.set(source, []);
  bySource.get(source).push(session);
}

let failed = 0;
const rows = [];
for (const [source, sessions] of bySource) {
  if (onlySource && source !== onlySource) continue;
  const name = SOURCE_LABELS[source]?.name || source;
  if (!sessions.length) {
    rows.push({ name, listed: 0, checked: 0, ok: 0, notes: 'no logs on this machine' });
    continue;
  }
  const checked = sessions.slice(0, perSource);
  const problems = new Map();
  let ok = 0;
  for (const session of checked) {
    let found;
    try {
      found = snapshotProblems(readTelemetrySnapshot(session.id, '', { accountUsage: null }), { sourceName: name });
    } catch (error) {
      found = [`threw ${error?.name || 'Error'}: ${String(error?.message || error).slice(0, 80)}`];
    }
    if (!found.length) ok += 1;
    for (const problem of found) {
      const ids = problems.get(problem) || [];
      ids.push(shortId(session.id));
      problems.set(problem, ids);
    }
  }
  failed += checked.length - ok;
  const notes = [...problems].map(([problem, ids]) => `${problem} (${ids.length}: ${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ', …' : ''})`);
  rows.push({ name, listed: sessions.length, checked: checked.length, ok, notes: notes.join('; ') });
}

const pad = (value, width) => String(value).padEnd(width);
console.log(`${pad('Source', 18)}${pad('Listed', 8)}${pad('Checked', 9)}${pad('OK', 5)}Notes`);
for (const row of rows) {
  console.log(`${pad(row.name, 18)}${pad(row.listed, 8)}${pad(row.checked, 9)}${pad(row.ok, 5)}${row.notes}`);
}
if (failed) {
  console.log(`\n${failed} checked session(s) with problems.`);
  process.exitCode = 1;
}
