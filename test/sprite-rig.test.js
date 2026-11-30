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
