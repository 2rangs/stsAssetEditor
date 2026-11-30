import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare } from '../web/views/validate.js';

const sk = (o) => ({ animations: [], events: [], bones: [], slots: [], width: 100, height: 200, ...o });

test('identical skeletons pass', () => {
  const a = sk({ animations: ['idle_loop', 'attack'], events: ['hit'], bones: ['root'], slots: ['eye'] });
  const r = compare(a, a, { bones: [], slots: ['eye'] });
  assert.deepEqual([r.errors.length, r.warnings.length], [0, 0]);
  assert.ok(r.passes.length >= 3);
});

test('missing animation, event, scene slot and scale are warnings', () => {
  const orig = sk({ animations: ['idle_loop', 'die'], events: ['hit'], bones: ['root', 'spark_attach'], slots: ['eye'] });
  const repl = sk({ animations: ['idle_loop'], events: [], bones: ['root'], slots: [], width: 300, height: 600 });
  const r = compare(orig, repl, { bones: ['spark_attach'], slots: ['eye'] });
  const text = r.warnings.map((w) => w.title + ' ' + w.detail).join('\n');
  assert.match(text, /die/);
  assert.match(text, /hit/);
  assert.match(text, /eye/);
  assert.match(text, /spark_attach/);
  assert.match(text, /3\.0배/);
  assert.equal(r.errors.length, 0);
});

test('bones not referenced by scenes are info only', () => {
  const r = compare(sk({ bones: ['root', 'arm'] }), sk({ bones: ['root'] }), { bones: [], slots: [] });
  assert.equal(r.warnings.length, 0);
  assert.match(r.info.map((i) => i.detail).join(), /arm/);
});

test('long bone lists are shortened', () => {
  const many = Array.from({ length: 30 }, (_, i) => `b${i}`);
  const r = compare(sk({ bones: many }), sk({ bones: [] }), { bones: [], slots: [] });
  assert.match(r.info[0].detail, /외 10개$/);
});

import { suggestMapping } from '../web/views/validate.js';

test('suggestMapping matches by meaning, not only exact names', () => {
  const game = ['attack', 'attack_heavy', 'cast', 'die', 'hurt', 'idle_loop', 'low_health_loop', 'relaxed_loop'];
  const mine = ['Idle', 'Attack_01', 'Attack_02', 'Hit', 'Death', 'Skill', 'walk'];
  assert.deepEqual(suggestMapping(game, mine), {
    attack: 'Attack_01', attack_heavy: 'Attack_02', cast: 'Skill', die: 'Death', hurt: 'Hit',
    idle_loop: 'Idle', low_health_loop: 'Idle', relaxed_loop: 'Idle',
  });
});

test('suggestMapping prefers exact names and leaves impossible ones empty', () => {
  const m = suggestMapping(['idle_loop', 'die', 'hurt'], ['idle_loop', 'idle', 'jump']);
  assert.equal(m.idle_loop, 'idle_loop');
  assert.equal(m.die, null);
  assert.equal(m.hurt, null);
});

test('suggestMapping falls back to idle for loops and to attack for heavy attack', () => {
  const m = suggestMapping(['attack_heavy', 'relaxed_loop', 'die'], ['idle', 'attack', 'fall']);
  assert.equal(m.attack_heavy, 'attack');
  assert.equal(m.relaxed_loop, 'idle');
  assert.equal(m.die, 'fall');
});

test('suggestMapping prefers the closest name when several match', () => {
  const m = suggestMapping(['die', 'idle_loop'], ['crouch-from fall', 'fall', 'idle-from fall', 'idle']);
  assert.equal(m.die, 'fall');
  assert.equal(m.idle_loop, 'idle');
});
