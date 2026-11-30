import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { transformSkeleton } from '../server/spine-convert.js';
import { loadRuntime, readSkeleton } from '../server/spine-runtimes.js';

const dir = new URL('../cache/fixtures/spine/4.2/', import.meta.url);
const have = fs.existsSync(new URL('hero-pro.skel', dir));
const hero = () => [fs.readFileSync(new URL('hero-pro.skel', dir)), fs.readFileSync(new URL('hero.atlas', dir), 'utf8')];

test('a keyframe spec becomes the animation, with the game duration and hit events', { skip: !have }, () => {
  const S = loadRuntime('4.2');
  const [skel, atlas] = hero();
  const base = readSkeleton('4.2', skel, atlas);
  const arm = base.bones[5].name, body = base.bones[1].name;
  const custom = { attack: { keys: [
    { bone: arm, time: 0, rotate: 0 }, { bone: arm, time: 0.3, rotate: 120 }, { bone: arm, time: 0.5, rotate: -60 },
    { bone: body, time: 0.5, x: 20, y: -10 }, { bone: body, time: 0.5, scaleX: 1.1, scaleY: 0.9 },
    { bone: 'nope', time: 0.1, rotate: 5 },
  ] } };
  const game = { animations: [{ name: 'attack', duration: 1.2, events: [{ name: 'hit', time: 0.6, int: 0, float: 0, string: null }] }], eventDefs: [{ name: 'hit', int: 0, float: 0, string: null }] };
  const d = readSkeleton('4.2', transformSkeleton(skel, atlas, { customAnimations: custom, game }), atlas);
  const a = d.findAnimation('attack');
  assert.ok(Math.abs(a.duration - 1.2) < 1e-4, 'stretched to the game duration');
  const rot = a.timelines.find((t) => t instanceof S.RotateTimeline && t.boneIndex === d.findBone(arm).index);
  const vals = Array.from({ length: rot.getFrameCount() }, (_, i) => [rot.frames[i * 2], rot.frames[i * 2 + 1]]);
  assert.deepEqual(vals.find(([t]) => Math.abs(t - 0.3) < 1e-4)?.[1], 120);
  assert.ok(Math.abs(vals[vals.length - 1][0] - 1.2) < 1e-4, 'last key at the end');
  assert.ok(a.timelines.some((t) => t instanceof S.TranslateTimeline && t.boneIndex === d.findBone(body).index));
  assert.ok(a.timelines.some((t) => t instanceof S.ScaleTimeline));
  const ev = a.timelines.find((t) => t instanceof S.EventTimeline);
  assert.ok(ev && Math.abs(ev.events[0].time - 0.6) < 1e-4, 'hit event at the same relative time');
  // other game animations untouched
  assert.ok(d.findAnimation('idle'));
});

test('without a saved map, game animations the file already has are kept (not replaced by idle)', { skip: !have }, () => {
  const S = loadRuntime('4.2');
  const [skel, atlas] = hero();
  const game = { animations: [{ name: 'idle', duration: 1, events: [] }, { name: 'attack', duration: 1, events: [] }, { name: 'cast', duration: 1, events: [] }], eventDefs: [] };
  const base = readSkeleton('4.2', skel, atlas);
  const d = readSkeleton('4.2', transformSkeleton(skel, atlas, { game }), atlas);
  assert.equal(d.findAnimation('attack').timelines.length, base.findAnimation('attack').timelines.length, 'attack stays attack');
  assert.equal(d.findAnimation('cast').duration, base.findAnimation('idle').duration, 'missing cast falls back to idle');
});
