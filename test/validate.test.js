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
