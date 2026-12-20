import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { botForCwd, mascotCode, readOrcaBots, resetOrcaBotsCache } from '../worker/orca-bots.mjs';

test('reads Orca bots from their homes and matches a session folder to its bot', () => {
  const home = mkdtempSync(join(tmpdir(), 'ci-bots-'));
  try {
    resetOrcaBotsCache();
    const dir = join(home, '.orca', 'bots');
    mkdirSync(join(dir, 'probe'), { recursive: true });
    mkdirSync(join(dir, 'broken'), { recursive: true });
    mkdirSync(join(dir, 'nameless'), { recursive: true });
    writeFileSync(join(dir, 'probe', 'bot.json'), JSON.stringify({ id: 'b1', name: ' Probe ', agent: 'claude', avatar: 'mascot:F1' }));
    writeFileSync(join(dir, 'broken', 'bot.json'), '{not json');
    writeFileSync(join(dir, 'nameless', 'bot.json'), JSON.stringify({ id: 'b2', name: '' }));

    const bots = readOrcaBots({ home });
    assert.deepEqual([...bots.keys()], ['probe']);
    assert.deepEqual(botForCwd(join(dir, 'probe'), bots, { home }), { id: 'b1', name: 'Probe', agent: 'claude', avatar: 'mascot:F1', folder: 'probe' });
    assert.equal(botForCwd(join(dir, 'probe', 'nested'), bots, { home })?.id, 'b1');
    assert.equal(botForCwd(join(dir, 'other'), bots, { home }), null);
    assert.equal(botForCwd(join(dir, 'probe', '..', '..', 'elsewhere'), bots, { home }), null);
    assert.equal(botForCwd('/work/app', bots, { home }), null);
    assert.equal(botForCwd('', bots, { home }), null);
  } finally {
    resetOrcaBotsCache();
    rmSync(home, { recursive: true, force: true });
  }
});

test('takes only well-formed mascot avatars', () => {
  assert.equal(mascotCode('mascot:F1'), 'F1');
  assert.equal(mascotCode('mascot:P3'), 'P3');
  assert.equal(mascotCode('mascot:../x'), '');
  assert.equal(mascotCode('https://example.com/a.png'), '');
  assert.equal(mascotCode(null), '');
});
