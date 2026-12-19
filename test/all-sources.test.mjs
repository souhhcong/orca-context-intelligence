// Every source the plugin reads, end to end: a session written the way that
// agent writes it (test/fixtures/sources.mjs), listed and opened the way the
// panel does (listTelemetrySessions, readTelemetrySnapshot), held to the
// same figures and the same snapshot invariants.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listTelemetrySessions, readTelemetrySnapshot } from '../worker/telemetry.mjs';
import { collectAllSessions } from '../vendor/orca-turn-metrics/src/adapters/index.ts';
import { SOURCE_LABELS } from '../vendor/orca-turn-metrics/src/protocol.ts';
import { EXPECTED, FIXTURES, SOURCE_ENV, clock } from './fixtures/sources.mjs';
import { snapshotProblems } from './invariants.mjs';

const ALL_ENABLED = { enabledSources: {}, opencodeDbPath: '', piSessionsPath: '', hermesStatePath: '', dshSessionsPath: '', zcodeDbPath: '' };

function isolatedHome(t, source) {
  const home = mkdtempSync(join(tmpdir(), `ci-${source}-`));
  const saved = Object.fromEntries(SOURCE_ENV.map((name) => [name, process.env[name]]));
  for (const name of SOURCE_ENV) delete process.env[name];
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
  });
  return home;
}

test('every source the adapters know has a fixture', () => {
  assert.deepEqual(FIXTURES.map((f) => f.source).sort(), Object.keys(SOURCE_LABELS).sort());
});

for (const fixture of FIXTURES) {
  const { source } = fixture;
  const expected = fixture.expected || EXPECTED;
  const perCall = fixture.level !== 'session';

  test(`${SOURCE_LABELS[source].name} (${source})`, async (t) => {
    const home = isolatedHome(t, source);
    const sessionId = fixture.write(home, clock());
    const key = `${source}|${encodeURIComponent(sessionId)}`;

    await t.test('is listed once, under its own id', () => {
      const { sessions } = listTelemetrySessions({ homeDir: home, limit: 100 });
      assert.deepEqual(sessions.map((s) => s.id), [key]);
      assert.ok(sessions[0].title, 'has a title');
    });

    const session = collectAllSessions(ALL_ENABLED, home, 250, [], 365 * 86_400_000)
      .find((s) => s.source === source && s.sessionId === sessionId);

    await t.test('counts every call once', () => {
      assert.ok(session, 'the adapter reads the session');
      assert.deepEqual(
        { input: session.totals.input, cached: session.totals.cached, output: session.totals.output },
        expected.totals
      );
      if (perCall) assert.equal(session.turnCount, expected.turns, 'user turns (tool results are not turns)');
    });

    const snapshot = readTelemetrySnapshot(key, '', { homeDir: home, accountUsage: null });

    await t.test('serves a sound snapshot', () => {
      if (!perCall && !snapshot.hasData) return;
      assert.equal(snapshot.hasData, true);
      assert.equal(snapshot.conversationId, key);
      assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot, 'JSON-safe');
      assert.deepEqual(snapshotProblems(snapshot, { sourceName: SOURCE_LABELS[source].name }), []);
      const again = readTelemetrySnapshot(key, snapshot.etag, { homeDir: home, accountUsage: null });
      assert.equal(again.unchanged, true, 'an unchanged session answers with its etag');
    });

    if (!perCall) return;

    await t.test('charts each turn by its first call and shows the last call as current', () => {
      const turns = (snapshot.turns || []).filter((turn) => !turn.isCheckpoint);
      assert.equal(snapshot.turnCount, expected.chartTurns ?? expected.turns);
      assert.deepEqual(turns.map((turn) => turn.contextTokens), expected.turnContexts);
      assert.equal(snapshot.currentContext, expected.currentContext);
      assert.ok(String(snapshot.rawModel || snapshot.modelName).includes(fixture.model), `model ${fixture.model}`);
    });

    if (!expected.category) return;

    await t.test('attributes the context to its tools', () => {
      assert.equal(snapshot.coverage.breakdown, true);
      assert.equal(snapshot.coverage.toolDetails, true);
      assert.ok(snapshot.breakdown[expected.category] > 0, `${expected.category} in ${JSON.stringify(snapshot.breakdown)}`);
      const sum = Object.values(snapshot.breakdown).reduce((a, b) => a + b, 0);
      assert.equal(sum, snapshot.currentContext, 'the categories add up to the context');
    });
  });
}
