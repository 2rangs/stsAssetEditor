import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSpriteSkeleton } from '../server/sprite-rig.js';
import { loadRuntime, readSkeleton } from '../server/spine-runtimes.js';
import { atlasPages } from '../server/godot.js';
import { skelVersion } from '../server/godot.js';

const GAME = { animations: [
  { name: 'idle_loop', duration: 2, events: [] },
  { name: 'attack', duration: 1.17, events: [] },
  { name: 'hurt', duration: 1, events: [] },
  { name: 'die', duration: 2.33, events: [] },
] };
const images = [{ name: 'girl.png', width: 400, height: 800 }, { name: 'girl_attack.png', width: 500, height: 780 }];

test('builds a 4.2 skeleton with one page per image', () => {
  const { skel, atlasText } = buildSpriteSkeleton({ images, assign: { idle_loop: 'girl.png', attack: 'girl_attack.png' }, game: GAME });
  assert.match(skelVersion(skel), /^4\.2\./);
  assert.deepEqual(atlasPages(atlasText), ['girl.png', 'girl_attack.png']);
  const d = readSkeleton('4.2', skel, atlasText);
  assert.deepEqual(d.bones.map((b) => b.name), ['root', 'body']);
  assert.equal(d.slots[0].attachmentName, 'girl');
  const region = d.defaultSkin.getAttachment(0, 'girl');
  assert.equal(region.width, 400);
  assert.equal(region.y, 400, 'feet on the ground: image bottom at y=0');
});

test('every game animation exists with the game duration, motion images swap in', () => {
  const S = loadRuntime('4.2');
  const { skel, atlasText } = buildSpriteSkeleton({ images, assign: { idle_loop: 'girl.png', attack: 'girl_attack.png' }, game: GAME });
  const d = readSkeleton('4.2', skel, atlasText);
  for (const g of GAME.animations) assert.ok(Math.abs(d.findAnimation(g.name).duration - g.duration) < 1e-4, g.name);
  const att = d.findAnimation('attack').timelines.find((t) => t instanceof S.AttachmentTimeline);
  assert.equal(att.attachmentNames[0], 'girl_attack');
  assert.ok(d.findAnimation('idle_loop').timelines.some((t) => t instanceof S.TranslateTimeline || t instanceof S.ScaleTimeline));
  const fade = d.findAnimation('die').timelines.find((t) => t instanceof S.AlphaTimeline || t instanceof S.RGBATimeline);
  assert.ok(fade, 'die fades out');
});

test('a single image is used for every motion', () => {
  const { skel, atlasText } = buildSpriteSkeleton({ images: [images[0]], assign: {}, game: GAME });
  const d = readSkeleton('4.2', skel, atlasText);
  assert.equal(d.slots[0].attachmentName, 'girl');
  assert.ok(d.findAnimation('hurt'));
});

test('rejects no images', () => {
  assert.throws(() => buildSpriteSkeleton({ images: [], assign: {}, game: GAME }), /그림/);
});

import { transformSkeleton } from '../server/spine-convert.js';

test('a drawn motion path replaces the body movement of that animation', () => {
  const S = loadRuntime('4.2');
  const { skel, atlasText } = buildSpriteSkeleton({ images: [images[0]], assign: {}, game: GAME });
  const path = [[0, 0], [20, -10], [60, -80]]; // forward and down: a slam
  const out = transformSkeleton(skel, atlasText, { motions: { attack: path }, scale: 2 });
  const d = readSkeleton('4.2', out, atlasText);
  const atk = d.findAnimation('attack');
  const body = d.findBone('body').index;
  const tr = atk.timelines.filter((t) => t instanceof S.TranslateTimeline && t.boneIndex === body);
  assert.equal(tr.length, 1, 'one translate timeline for the body');
  const f = tr[0].frames, n = tr[0].getFrameCount();
  // reaches the end of the path (scaled ×2) and returns home at the end of the animation
  const xs = Array.from({ length: n }, (_, i) => f[i * 3 + 1]), ys = Array.from({ length: n }, (_, i) => f[i * 3 + 2]);
  assert.ok(xs.some((x) => Math.abs(x - 120) < 1e-3) && ys.some((y) => Math.abs(y + 160) < 1e-3));
  assert.equal(xs[n - 1], 0); assert.equal(ys[n - 1], 0);
  assert.ok(Math.abs(f[(n - 1) * 3] - atk.duration) < 1e-4, 'ends at the animation end');
  const rot = atk.timelines.find((t) => t instanceof S.RotateTimeline && t.boneIndex === body);
  const angles = Array.from({ length: rot.getFrameCount() }, (_, i) => rot.frames[i * 2 + 1]);
  assert.ok(Math.min(...angles) < -5, 'leans forward while moving down');
  // other animations untouched
  assert.ok(d.findAnimation('idle_loop').timelines.some((t) => t instanceof S.ScaleTimeline));
});

test('on a rigged character the root bone follows the path', () => {
  const S = loadRuntime('4.2');
  const { skel, atlasText } = buildSpriteSkeleton({ images: [images[0]], assign: {}, game: GAME });
  // pretend it is a rig: no bone called body → root
  const out = transformSkeleton(skel, atlasText, { motions: { hurt: [[0, 0], [-30, 0]] }, motionBone: 'root' });
  const d = readSkeleton('4.2', out, atlasText);
  assert.ok(d.findAnimation('hurt').timelines.some((t) => t instanceof S.TranslateTimeline && t.boneIndex === 0));
});
