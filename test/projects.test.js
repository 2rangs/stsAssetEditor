import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProjectStore } from '../server/projects.js';
import { solidPng } from '../server/png.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
const skel = (v) => { const b = Buffer.from(v); return Buffer.concat([Buffer.alloc(8, 1), Buffer.from([b.length + 1]), b, Buffer.alloc(8)]); };
const atlas = (...pages) => pages.map((p) => `${p}\nsize:4,4\nr\nbounds:0,0,4,4\n`).join('\n');
const ASSET = 'animations/characters/ironclad/ironclad_skel_data.tres';
const meta = { id: 'my_mod', name: 'My Mod', author: 'me', version: '0.1.0', description: '' };

test('create, list, get project', () => {
  const s = createProjectStore(tmp());
  s.createProject(meta);
  assert.deepEqual(s.listProjects().map((p) => p.id), ['my_mod']);
  assert.deepEqual(s.getProject('my_mod').replacements, {});
  assert.throws(() => s.createProject(meta), /이미/);
  assert.throws(() => s.createProject({ ...meta, id: 'Bad Id' }), /ID/);
});

test('broken 4.1 skel reports a conversion failure', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: 'a.skel', data: skel('4.1.20') }, { name: 'a.atlas', data: Buffer.from(atlas('a.png')) }, { name: 'a.png', data: solidPng(4, 4, [0, 0, 0, 255]) }]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /4\.1 파일을 4\.2로 변환하지 못했습니다/);
  assert.deepEqual(s.getProject('my_mod').replacements, {});
});

test('rejects missing atlas page', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: 'a.skel', data: skel('4.2.43') }, { name: 'a.atlas', data: Buffer.from(atlas('a.png', 'b.png')) }, { name: 'a.png', data: solidPng(4, 4, [0, 0, 0, 255]) }]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /b\.png/);
});

test('valid replacement stored and readable', () => {
  const dir = tmp();
  const s = createProjectStore(dir); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: 'hero.skel', data: skel('4.2.43') }, { name: 'hero.atlas', data: Buffer.from(atlas('hero.png', 'hero_2.png')) }, { name: 'hero.png', data: solidPng(4, 4, [0, 0, 0, 255]) }, { name: 'hero_2.png', data: solidPng(4, 4, [0, 0, 0, 255]) }]);
  assert.equal(r.ok, true, r.errors.join());
  const rep = s.getProject('my_mod').replacements[ASSET];
  assert.equal(rep.skel, 'hero.skel');
  assert.deepEqual(rep.pages, ['hero.png', 'hero_2.png']);
  assert.ok(s.readReplacementFile('my_mod', ASSET, 'hero_2.png').length > 0);
  const loaded = s.loadReplacement('my_mod', ASSET);
  assert.equal(loaded.pages.length, 2);
  assert.match(loaded.atlasText, /hero_2\.png/);
  assert.throws(() => s.readReplacementFile('my_mod', ASSET, '../project.json'), /파일/);
  s.removeReplacement('my_mod', ASSET);
  assert.deepEqual(s.getProject('my_mod').replacements, {});
});

test('rejects unsafe upload names', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: '../x.skel', data: skel('4.2.43') }]);
  assert.equal(r.ok, false);
});

import { skelVersion } from '../server/godot.js';
const heroDir = new URL('../cache/fixtures/spine/4.1/', import.meta.url);
const haveHero = fs.existsSync(new URL('hero-pro.skel', heroDir));
const heroFiles = (skelName) => [
  { name: skelName, data: fs.readFileSync(new URL(skelName, heroDir)) },
  { name: 'hero.atlas', data: fs.readFileSync(new URL('hero.atlas', heroDir)) },
  { name: 'hero.png', data: fs.readFileSync(new URL('hero.png', heroDir)) },
];

test('4.1 binary upload is converted to 4.2', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.skel'));
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(r.convertedFrom, '4.1');
  assert.match(skelVersion(s.loadReplacement('my_mod', ASSET).skel), /^4\.2\./);
});

test('4.1 JSON upload is converted to a 4.2 .skel', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.json'));
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(r.replacement.skel, 'hero-pro.skel');
  assert.match(skelVersion(s.loadReplacement('my_mod', ASSET).skel), /^4\.2\./);
});

test('3.8 upload is rejected with the supported versions', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: 'a.json', data: Buffer.from('{"skeleton":{"spine":"3.8.99"}}') }, { name: 'a.atlas', data: Buffer.from(atlas('a.png')) }, { name: 'a.png', data: solidPng(4, 4, [0, 0, 0, 255]) }]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /4\.0, 4\.1, 4\.2/);
});

import { listAnimations } from '../server/spine-convert.js';

test('animation map is stored and applied to the skeleton served and built', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const up = s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.skel'));
  assert.equal(up.ok, true);
  const before = s.getReplacementAnimations('my_mod', ASSET);
  assert.ok(before.animations.some((a) => a.name === 'idle'));
  assert.deepEqual(before.map, {});

  s.setAnimationMap('my_mod', ASSET, { idle_loop: 'idle', die: 'fall', hurt: null });
  assert.deepEqual(s.getProject('my_mod').replacements[ASSET].animationMap, { idle_loop: 'idle', die: 'fall' });

  const atlasText = fs.readFileSync(new URL('hero.atlas', heroDir), 'utf8');
  for (const skelBuf of [s.loadReplacement('my_mod', ASSET).skel, s.readReplacementFile('my_mod', ASSET, 'hero-pro.skel')]) {
    const names = listAnimations(skelBuf, atlasText).map((a) => a.name);
    assert.ok(names.includes('idle_loop') && names.includes('die'), names.join());
  }
  // The dropdown still lists the file's own animations, not the renamed copies.
  assert.ok(!s.getReplacementAnimations('my_mod', ASSET).animations.some((a) => a.name === 'idle_loop'));
});

test('animation map rejects animations the file does not have', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.skel'));
  assert.throws(() => s.setAnimationMap('my_mod', ASSET, { idle_loop: 'nope' }), /nope/);
});

import { readSkeleton, loadRuntime } from '../server/spine-runtimes.js';

test('scale is stored per replacement and applied to served and built skeletons', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.skel'));
  const atlasText = fs.readFileSync(new URL('hero.atlas', heroDir), 'utf8');
  const width = (buf) => readSkeleton('4.2', buf, atlasText).defaultSkin.getAttachments().find((e) => e.attachment.width).attachment.width;
  const w1 = width(s.readReplacementFile('my_mod', ASSET, 'hero-pro.skel'));
  assert.equal(s.setScale('my_mod', ASSET, 3), 3);
  assert.ok(Math.abs(width(s.readReplacementFile('my_mod', ASSET, 'hero-pro.skel')) - w1 * 3) < 1e-3);
  assert.ok(Math.abs(width(s.loadReplacement('my_mod', ASSET).skel) - w1 * 3) < 1e-3);
  assert.throws(() => s.setScale('my_mod', ASSET, 0), /배율/);
  assert.throws(() => s.setScale('my_mod', ASSET, 500), /배율/);
});

test('effect points are stored and applied to the served skeleton', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.skel'));
  const atlasText = fs.readFileSync(new URL('hero.atlas', heroDir), 'utf8');
  const parent = readSkeleton('4.2', s.readReplacementFile('my_mod', ASSET, 'hero-pro.skel'), atlasText).bones[1].name;
  s.setEffectPoints('my_mod', ASSET, { slots: { eye_attach_slot: { bone: parent, x: 1, y: 2 } } });
  const d = readSkeleton('4.2', s.readReplacementFile('my_mod', ASSET, 'hero-pro.skel'), atlasText);
  assert.ok(d.findSlot('eye_attach_slot'));
  assert.throws(() => s.setEffectPoints('my_mod', ASSET, { slots: { a: { bone: 'nope', x: 0, y: 0 } } }), /nope/);
  assert.throws(() => s.setEffectPoints('my_mod', ASSET, { slots: { a: { bone: parent, x: 'x', y: 0 } } }), /숫자/);
});

test('replacePage swaps one page and keeps the replacement settings', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.skel'));
  s.setAnimationMap('my_mod', ASSET, { idle_loop: 'idle' });
  s.setScale('my_mod', ASSET, 2);
  const png = solidPng(8, 8, [255, 0, 0, 255]);
  s.replacePage('my_mod', ASSET, 'hero.png', png);
  assert.deepEqual(s.readReplacementFile('my_mod', ASSET, 'hero.png'), png);
  const rep = s.getProject('my_mod').replacements[ASSET];
  assert.deepEqual(rep.animationMap, { idle_loop: 'idle' });
  assert.equal(rep.scale, 2);
  assert.throws(() => s.replacePage('my_mod', ASSET, 'nope.png', png), /페이지/);
  assert.throws(() => s.replacePage('my_mod', ASSET, 'hero.png', Buffer.from('not png')), /PNG/);
});

test('replacement remembers it was built from the original', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const files = [{ name: 'a.skel', data: skel('4.2.43') }, { name: 'a.atlas', data: Buffer.from(atlas('a.png')) }, { name: 'a.png', data: solidPng(4, 4, [0, 0, 0, 255]) }];
  // fake skeleton bytes are fine here: no conversion for a 4.2 binary
  assert.equal(s.setReplacement('my_mod', ASSET, files, { basedOnOriginal: true }).ok, true);
  assert.equal(s.getProject('my_mod').replacements[ASSET].basedOnOriginal, true);
  s.setReplacement('my_mod', ASSET, files);
  assert.equal(s.getProject('my_mod').replacements[ASSET].basedOnOriginal, false);
});

test('createFromImages builds a playable replacement from finished pictures', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const game = { animations: [{ name: 'idle_loop', duration: 2, events: [] }, { name: 'attack', duration: 1, events: [] }] };
  const r = s.createFromImages('my_mod', ASSET, [
    { name: 'girl.png', data: solidPng(40, 80, [255, 0, 255, 255]) },
    { name: 'girl atk.png', data: solidPng(50, 78, [0, 255, 255, 255]) },
  ], { attack: 'girl atk.png' }, game);
  assert.equal(r.ok, true, r.errors?.join());
  const rep = s.getProject('my_mod').replacements[ASSET];
  assert.equal(rep.fromImages, true);
  assert.deepEqual(rep.pages.length, 2);
  const atlasText = s.readReplacementFile('my_mod', ASSET, rep.atlas).toString();
  const d = readSkeleton('4.2', s.readReplacementFile('my_mod', ASSET, rep.skel), atlasText);
  assert.ok(d.findAnimation('attack') && d.findAnimation('idle_loop'));
  assert.equal(s.createFromImages('my_mod', ASSET, [{ name: 'x.png', data: Buffer.from('nope') }], {}, game).ok, false);
});

test('motion paths are stored per animation and applied to the served skeleton', { skip: !haveHero }, () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  s.setReplacement('my_mod', ASSET, heroFiles('hero-pro.skel'));
  s.setMotionPath('my_mod', ASSET, 'attack', [[0, 0], [30, 0], [80, -40]]);
  assert.deepEqual(s.getProject('my_mod').replacements[ASSET].motions.attack, [[0, 0], [30, 0], [80, -40]]);
  const atlasText = fs.readFileSync(new URL('hero.atlas', heroDir), 'utf8');
  const S = loadRuntime('4.2');
  const d = readSkeleton('4.2', s.readReplacementFile('my_mod', ASSET, 'hero-pro.skel'), atlasText);
  assert.ok(d.findAnimation('attack').timelines.some((t) => t instanceof S.TranslateTimeline && t.boneIndex === 0));
  s.setMotionPath('my_mod', ASSET, 'attack', null);
  assert.equal(s.getProject('my_mod').replacements[ASSET].motions.attack, undefined);
  assert.throws(() => s.setMotionPath('my_mod', ASSET, 'attack', [[0, 'x']]), /좌표/);
});

test('createFromLayers builds a layered puppet replacement from packed pages', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const joints = { neck: [50, 20], pelvis: [50, 60], shoulder_r: [60, 25], elbow_r: [70, 40], hand_r: [75, 55], hip_l: [45, 62], knee_l: [44, 80], foot_l: [44, 98] };
  const full = (c, r) => ({ cols: c, rows: r, cells: new Array(c * r).fill(1) });
  const r = s.createFromLayers('my_mod', ASSET, {
    canvas: { width: 100, height: 100 },
    pages: [{ name: 'layers.png', data: solidPng(64, 64, [200, 100, 50, 255]) }],
    parts: [
      { name: 'torso', page: 'layers.png', rect: { x: 40, y: 20, w: 20, h: 40 }, pagePos: { x: 0, y: 0 }, mask: full(2, 4), bones: null },
      { name: 'arm r', page: 'layers.png', rect: { x: 60, y: 25, w: 18, h: 32 }, pagePos: { x: 22, y: 0 }, mask: full(2, 3), bones: null },
    ],
    joints, facing: 'right',
  }, null);
  assert.equal(r.ok, true, r.errors?.join());
  const rep = s.getProject('my_mod').replacements[ASSET];
  assert.equal(rep.fromPuppet, true);
  const atlasText = s.readReplacementFile('my_mod', ASSET, rep.atlas).toString();
  const d = readSkeleton('4.2', s.readReplacementFile('my_mod', ASSET, rep.skel), atlasText);
  assert.deepEqual(d.slots.map((x) => x.name), ['torso', 'arm_r']);
  assert.ok(d.findBone('upper_arm_r'));
});
