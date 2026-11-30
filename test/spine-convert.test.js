import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRuntime, readSkeleton } from '../server/spine-runtimes.js';
import { convertTo42, detectSpineVersion } from '../server/spine-convert.js';
import { skelVersion } from '../server/godot.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fx = (ver, f) => path.join(root, 'cache/fixtures/spine', ver, f);
const have = fs.existsSync(fx('4.2', 'hero-pro.skel'));
const read = (ver, f) => fs.readFileSync(fx(ver, f));
const atlas = (ver) => read(ver, 'hero.atlas').toString('utf8');

// Normalized, rounded view of everything the game runtime uses from SkeletonData.
function fingerprint(d) {
  const S = loadRuntime('4.2');
  const r = (v) => v;
  const arr = (a) => (a ? Array.from(a, r) : null);
  const color = (c) => c && [c.r, c.g, c.b, c.a].map(r);
  const att = (a) => {
    const base = { name: a.name, type: a.constructor.name };
    if (a instanceof S.RegionAttachment) return { ...base, path: a.path, x: r(a.x), y: r(a.y), rotation: r(a.rotation), scaleX: r(a.scaleX), scaleY: r(a.scaleY), width: r(a.width), height: r(a.height), color: color(a.color) };
    if (a instanceof S.MeshAttachment) return { ...base, path: a.path, parent: a.getParentMesh()?.name ?? null, bones: a.getParentMesh() ? null : a.bones, vertices: a.getParentMesh() ? null : arr(a.vertices), uvs: a.getParentMesh() ? null : arr(a.regionUVs), triangles: a.getParentMesh() ? null : a.triangles, hull: a.hullLength, color: color(a.color) };
    if (a instanceof S.ClippingAttachment) return { ...base, end: a.endSlot?.name, vertices: arr(a.vertices), bones: a.bones };
    if (a instanceof S.PointAttachment) return { ...base, x: r(a.x), y: r(a.y), rotation: r(a.rotation) };
    if (a instanceof S.PathAttachment) return { ...base, closed: a.closed, constantSpeed: a.constantSpeed, lengths: arr(a.lengths), vertices: arr(a.vertices), bones: a.bones };
    if (a instanceof S.BoundingBoxAttachment) return { ...base, vertices: arr(a.vertices), bones: a.bones };
    return base;
  };
  return {
    bones: d.bones.map((b) => ({ name: b.name, parent: b.parent?.name ?? null, x: r(b.x), y: r(b.y), rotation: r(b.rotation), scaleX: r(b.scaleX), scaleY: r(b.scaleY), shearX: r(b.shearX), shearY: r(b.shearY), length: r(b.length), inherit: b.inherit, skinRequired: b.skinRequired })),
    slots: d.slots.map((s) => ({ name: s.name, bone: s.boneData.name, color: color(s.color), dark: color(s.darkColor), attachment: s.attachmentName, blend: s.blendMode })),
    ik: d.ikConstraints.map((c) => ({ name: c.name, order: c.order, bones: c.bones.map((b) => b.name), target: c.target.name, mix: r(c.mix), softness: r(c.softness), bend: c.bendDirection, compress: c.compress, stretch: c.stretch, uniform: c.uniform })),
    transform: d.transformConstraints.map((c) => ({ name: c.name, order: c.order, bones: c.bones.map((b) => b.name), target: c.target.name, mix: [c.mixRotate, c.mixX, c.mixY, c.mixScaleX, c.mixScaleY, c.mixShearY].map(r), off: [c.offsetRotation, c.offsetX, c.offsetY, c.offsetScaleX, c.offsetScaleY, c.offsetShearY].map(r), local: c.local, relative: c.relative })),
    path: d.pathConstraints.map((c) => ({ name: c.name, order: c.order, target: c.target.name, bones: c.bones.map((b) => b.name), modes: [c.positionMode, c.spacingMode, c.rotateMode], vals: [c.offsetRotation, c.position, c.spacing, c.mixRotate, c.mixX, c.mixY].map(r) })),
    // Editors list a skin's bones/constraints in different orders; the set is what matters.
    skins: d.skins.map((s) => ({ name: s.name, bones: s.bones.map((b) => b.name).sort(), constraints: s.constraints.map((c) => c.name).sort(), attachments: s.getAttachments().map((e) => ({ slot: e.slotIndex, key: e.name, ...att(e.attachment) })) })),
    events: d.events.map((e) => ({ name: e.name, i: e.intValue, f: r(e.floatValue), s: e.stringValue, audio: e.audioPath })),
    animations: d.animations.map((a) => ({
      name: a.name, duration: r(a.duration),
      timelines: a.timelines.map((t) => ({
        type: t.constructor.name,
        // Deform/sequence ids embed a runtime creation counter; identify them by slot + attachment name instead.
        ids: t.attachment ? [t.slotIndex, t.attachment.name] : t.getPropertyIds(), frames: arr(t.frames),
        curves: t.curves ? arr(t.curves) : null,
        attachments: t.attachmentNames ?? null, drawOrders: t.drawOrders ?? null,
        events: t.events ? t.events.map((e) => [r(e.time), e.data.name, e.intValue, r(e.floatValue), e.stringValue]) : null,
        vertices: t.vertices ? t.vertices.map(arr) : null,
      })),
    })),
  };
}

// Deep compare with a numeric tolerance; reports the first differing path.
function assertClose(a, e, tol, p = '') {
  if (typeof e === 'number' && typeof a === 'number') {
    if (Math.abs(a - e) > tol) assert.fail(`${p}: ${a} vs ${e} (tol ${tol})`);
    return;
  }
  if (e && typeof e === 'object') {
    assert.ok(a && typeof a === 'object', `${p}: missing`);
    if (Array.isArray(e)) assert.equal(a.length, e.length, `${p}: length`);
    for (const k of Object.keys(e)) assertClose(a[k], e[k], tol, `${p}.${k}`);
    return;
  }
  assert.equal(a, e, p);
}

function assertSameSkeleton(actual, expected, tol) {
  assertClose(fingerprint(actual), fingerprint(expected), tol);
}

test('detects spine versions', { skip: !have }, () => {
  assert.equal(detectSpineVersion(read('4.0', 'hero-pro.skel')), '4.0');
  assert.equal(detectSpineVersion(read('4.1', 'hero-pro.json')), '4.1');
  assert.equal(detectSpineVersion(read('4.2', 'hero-pro.skel')), '4.2');
  assert.equal(detectSpineVersion(Buffer.from('{"skeleton":{"spine":"3.8.99"}}')), '3.8');
});

test('round trip: official 4.2 binary rewritten is identical to the original', { skip: !have }, () => {
  const original = readSkeleton('4.2', read('4.2', 'hero-pro.skel'), atlas('4.2'));
  const out = convertTo42(read('4.2', 'hero-pro.skel'), atlas('4.2'));
  assert.match(skelVersion(out), /^4\.2\./);
  assertSameSkeleton(readSkeleton('4.2', out, atlas('4.2')), original, 1e-4);
});

for (const [ver, file] of [['4.1', 'hero-pro.skel'], ['4.1', 'hero-pro.json'], ['4.0', 'hero-pro.skel'], ['4.0', 'hero-pro.json']]) {
  test(`converts ${ver} ${file} to the same skeleton as the official 4.2 export`, { skip: !have }, () => {
    const out = convertTo42(read(ver, file), atlas(ver));
    assert.match(skelVersion(out), /^4\.2\./);
    // JSON exports are rounded by the editor, so compare like with like.
    const official = readSkeleton('4.2', read('4.2', file), atlas('4.2'));
    // Different editor versions store mesh coordinates up to ~0.005 apart.
    assertSameSkeleton(readSkeleton('4.2', out, atlas(ver)), official, 0.02);
  });
}

test('rejects unsupported versions with a clear message', () => {
  assert.throws(() => convertTo42(Buffer.from('{"skeleton":{"spine":"3.8.99"}}'), ''), /3\.8.*지원하지 않습니다/);
});

import { renameAnimations, listAnimations } from '../server/spine-convert.js';

test('renameAnimations adds game-named copies and keeps the originals', { skip: !have }, () => {
  const src = read('4.2', 'hero-pro.skel');
  const out = renameAnimations(src, atlas('4.2'), { idle_loop: 'idle', low_health_loop: 'idle', die: 'fall' });
  const d = readSkeleton('4.2', out, atlas('4.2'));
  const names = d.animations.map((a) => a.name);
  for (const n of ['idle_loop', 'low_health_loop', 'die', 'idle', 'attack']) assert.ok(names.includes(n), n);
  assert.equal(d.findAnimation('idle_loop').duration, d.findAnimation('idle').duration);
  assert.equal(d.findAnimation('die').timelines.length, d.findAnimation('fall').timelines.length);
});

test('renameAnimations: a game name already present in the file is replaced by the mapped one', { skip: !have }, () => {
  const out = renameAnimations(read('4.2', 'hero-pro.skel'), atlas('4.2'), { attack: 'run' });
  const d = readSkeleton('4.2', out, atlas('4.2'));
  assert.equal(d.animations.filter((a) => a.name === 'attack').length, 1);
  assert.equal(d.findAnimation('attack').duration, d.findAnimation('run').duration);
});

test('renameAnimations rejects unknown source animation', { skip: !have }, () => {
  assert.throws(() => renameAnimations(read('4.2', 'hero-pro.skel'), atlas('4.2'), { idle_loop: 'nope' }), /nope/);
});

test('listAnimations returns names and durations', { skip: !have }, () => {
  const list = listAnimations(read('4.2', 'hero-pro.skel'), atlas('4.2'));
  assert.ok(list.some((a) => a.name === 'idle' && a.duration > 0));
});

import { transformSkeleton } from '../server/spine-convert.js';

test('transformSkeleton scales positions, sizes and translate keys', { skip: !have }, () => {
  const src = read('4.2', 'hero-pro.skel');
  const a = readSkeleton('4.2', src, atlas('4.2'));
  const b = readSkeleton('4.2', transformSkeleton(src, atlas('4.2'), { scale: 0.5 }), atlas('4.2'));
  const bone = a.bones.findIndex((x) => Math.abs(x.x) > 1);
  assert.ok(Math.abs(b.bones[bone].x - a.bones[bone].x * 0.5) < 1e-3);
  assert.ok(Math.abs(b.bones[bone].length - a.bones[bone].length * 0.5) < 1e-3);
  const reg = (d) => d.defaultSkin.getAttachments().find((e) => e.attachment.width)?.attachment;
  assert.ok(Math.abs(reg(b).width - reg(a).width * 0.5) < 1e-3);
  const S = loadRuntime('4.2');
  const tr = (d) => d.animations.flatMap((x) => x.timelines).find((t) => t instanceof S.TranslateTimeline);
  assert.ok(Math.abs(tr(b).frames[1] - tr(a).frames[1] * 0.5) < 1e-3);
  // Rotation/scale keys are unit-less and stay the same.
  assert.equal(b.bones[bone].rotation, a.bones[bone].rotation);
});

test('transformSkeleton combines scale and animation map', { skip: !have }, () => {
  const out = transformSkeleton(read('4.2', 'hero-pro.skel'), atlas('4.2'), { scale: 2, map: { idle_loop: 'idle' } });
  const d = readSkeleton('4.2', out, atlas('4.2'));
  assert.ok(d.findAnimation('idle_loop'));
});

const GAME = {
  animations: [
    { name: 'idle_loop', duration: 2, events: [] },
    { name: 'attack', duration: 1, events: [{ name: 'attack_slash_start', time: 0.5, int: 0, float: 0, string: null }] },
    { name: 'hurt', duration: 1, events: [] },
  ],
  eventDefs: [{ name: 'attack_slash_start', int: 0, float: 0, string: null, audioPath: null }],
};

test('game events are copied at the same relative time into mapped animations', { skip: !have }, () => {
  const out = transformSkeleton(read('4.2', 'hero-pro.skel'), atlas('4.2'), { map: { idle_loop: 'idle', attack: 'attack' }, game: GAME });
  const d = readSkeleton('4.2', out, atlas('4.2'));
  const S = loadRuntime('4.2');
  const atk = d.findAnimation('attack');
  const et = atk.timelines.find((t) => t instanceof S.EventTimeline);
  const ev = et.events.find((e) => e.data.name === 'attack_slash_start');
  assert.ok(ev, 'event copied');
  assert.ok(Math.abs(ev.time - atk.duration * 0.5) < 1e-4);
  assert.ok(d.findEvent('attack_slash_start'));
  // the source animation of the same name in the file keeps its own events untouched elsewhere
  assert.ok(d.findAnimation('idle'));
});

test('unmatched game animations fall back to the idle mapping; ones the file has are kept', { skip: !have }, () => {
  const src = read('4.2', 'hero-pro.skel');
  const base = readSkeleton('4.2', src, atlas('4.2'));
  const d = readSkeleton('4.2', transformSkeleton(src, atlas('4.2'), { map: { idle_loop: 'idle' }, game: GAME }), atlas('4.2'));
  assert.equal(d.findAnimation('hurt').duration, d.findAnimation('idle').duration, 'hero has no hurt → idle');
  assert.equal(d.findAnimation('attack').duration, base.findAnimation('attack').duration, 'hero has attack → kept');
  // the kept attack still gets the game's hit event
  const S = loadRuntime('4.2');
  assert.ok(d.findAnimation('attack').timelines.some((t) => t instanceof S.EventTimeline));
});

test('effect points add game-named slots and bones on helper bones', { skip: !have }, () => {
  const src = read('4.2', 'hero-pro.skel');
  const base = readSkeleton('4.2', src, atlas('4.2'));
  const parent = base.bones.find((b) => b.name !== 'root').name;
  const effects = {
    slots: { eye_attach_slot: { bone: parent, x: 10, y: 5 } },
    bones: { spark_attach: { bone: parent, x: -4, y: 2 } },
  };
  const d = readSkeleton('4.2', transformSkeleton(src, atlas('4.2'), { effects, scale: 2 }), atlas('4.2'));
  const slot = d.findSlot('eye_attach_slot');
  assert.ok(slot, 'slot added');
  assert.equal(slot.attachmentName, null);
  assert.equal(slot.boneData.parent.name, parent);
  assert.ok(Math.abs(slot.boneData.x - 20) < 1e-4 && Math.abs(slot.boneData.y - 10) < 1e-4, 'offset scaled with the skeleton');
  const bone = d.findBone('spark_attach');
  assert.equal(bone.parent.name, parent);
  assert.ok(Math.abs(bone.x + 8) < 1e-4);
  assert.equal(d.slots.length, base.slots.length + 1);
});

test('effect points never duplicate names the file already has', { skip: !have }, () => {
  const src = read('4.2', 'hero-pro.skel');
  const base = readSkeleton('4.2', src, atlas('4.2'));
  const existing = base.slots[0].name;
  const d = readSkeleton('4.2', transformSkeleton(src, atlas('4.2'), { effects: { slots: { [existing]: { bone: 'root', x: 0, y: 0 } } } }), atlas('4.2'));
  assert.equal(d.slots.filter((s) => s.name === existing).length, 1);
});

test('effect point with unknown parent bone is rejected', { skip: !have }, () => {
  assert.throws(() => transformSkeleton(read('4.2', 'hero-pro.skel'), atlas('4.2'), { effects: { slots: { x: { bone: 'nope', x: 0, y: 0 } } } }), /nope/);
});
