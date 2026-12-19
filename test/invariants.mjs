// What any snapshot the panel is served must satisfy, whatever the source:
// used by the all-sources suite on fixtures and by scripts/smoke-sources.mjs
// on the logs of this machine.

/** Paths to numbers in `value` that are not finite (NaN, Infinity). */
export function nonFinite(value, path = '$', out = []) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) out.push(path);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => nonFinite(item, `${path}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) nonFinite(item, `${path}.${key}`, out);
  }
  return out;
}

/**
 * Problems with a served snapshot, as short messages (no session content).
 * A context above the model's window usually means calls were summed: the
 * failure Copilot's shutdown totals and per-turn sums used to produce.
 */
export function snapshotProblems(snapshot, { sourceName } = {}) {
  const problems = [];
  if (!snapshot?.hasData) return ['no data'];
  const bad = nonFinite(snapshot);
  if (bad.length) problems.push(`non-finite numbers at ${bad.slice(0, 3).join(', ')}`);
  try {
    JSON.stringify(snapshot);
  } catch {
    problems.push('not JSON-safe');
  }
  if (!snapshot.etag) problems.push('no etag');
  const rate = snapshot.cache?.cacheRate;
  if (!(rate >= 0 && rate <= 1)) problems.push(`cache rate ${rate} outside 0..1`);
  if (sourceName && snapshot.coverage && snapshot.coverage.source !== sourceName) {
    problems.push(`coverage names ${snapshot.coverage.source}`);
  }
  const limit = Number(snapshot.modelContextLimit) || 0;
  const measured = snapshot.coverage?.measuredContext !== false;
  if (measured && limit > 0) {
    if (snapshot.currentContext > limit * 1.05) {
      problems.push(`current context ${snapshot.currentContext} above the ${limit} window`);
    }
    const over = (snapshot.turns || []).filter((turn) => turn.contextTokens > limit * 1.05);
    if (over.length) problems.push(`${over.length} charted turn(s) above the ${limit} window`);
  }
  if (snapshot.currentContext < 0) problems.push('negative current context');
  const turns = (snapshot.turns || []).filter((turn) => !turn.isCheckpoint);
  if (measured && turns.length === 0) problems.push('no charted turns');
  return problems;
}
