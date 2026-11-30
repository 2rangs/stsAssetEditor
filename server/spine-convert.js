// Convert Spine 4.0 / 4.1 / 4.2 skeletons (binary or JSON) to the Spine 4.2 binary format.
// The input is read with the official runtime of its own version; the resulting SkeletonData is written
// following the 4.2 SkeletonBinary reader (spine-core 4.2 dist/SkeletonBinary.js) field by field.
import { loadRuntime, readSkeleton, SUPPORTED_INPUT } from './spine-runtimes.js';
import { skelVersion } from './godot.js';

export const OUTPUT_VERSION = '4.2.43';
const CURVE_LINEAR = 0, CURVE_STEPPED = 1, CURVE_BEZIER = 2;
const BEZIER_SIZE = 18;

export function detectSpineVersion(buf) {
  let v;
  if (buf[0] === 0x7b) {
    try { v = JSON.parse(buf.toString('utf8')).skeleton?.spine; } catch { v = null; }
  } else {
    try { v = skelVersion(buf); } catch { v = null; }
  }
  const m = /^(\d+\.\d+)/.exec(v || '');
  return m ? m[1] : null;
}

export function convertTo42(skel, atlasText) {
  const version = detectSpineVersion(skel);
  if (!SUPPORTED_INPUT.includes(version)) {
    throw new Error(`Spine ${version || '알 수 없는'} 버전은 지원하지 않습니다. 4.0, 4.1, 4.2 파일만 변환할 수 있습니다.`);
  }
  const S = loadRuntime(version);
  const data = readSkeleton(version, skel, atlasText);
  return new Writer42(S, data).write();
}

export function listAnimations(skel42, atlasText) {
  return readSkeleton('4.2', skel42, atlasText).animations.map((a) => ({ name: a.name, duration: a.duration }));
}

// Apply the editor's per-replacement settings to a 4.2 skeleton:
//  map:   { gameAnimationName: sourceAnimationName } — adds a copy of each source under the game name
//         (replacing any animation already called that) and keeps every other animation as is.
//  scale: uniform size factor (positions, sizes, translate keys, deforms).
//  game:  { animations: [{ name, duration, events: [{ name, time, int, float, string, volume, balance }] }],
//           eventDefs: [{ name, int, float, string, audioPath, volume, balance }] } from the original asset.
//         With it, unmatched game animations fall back to the idle mapping, and the original's events
//         (hit timing, sounds) are copied into each copy at the same relative time.
//  effects: { slots: { name: { bone, x, y } }, bones: { name: { bone, x, y } } } — attach points the game's
//         scenes look up by name (SpineSlotNode / SpineBoneNode). Each becomes a bone under `bone` at the local
//         offset (x, y in unscaled units); slots get an empty slot on such a helper bone.
//  motions: { animationName: [[x, y], ...] } — a drawn path (unscaled units, relative to the start) the body
//         follows: along the path in the first half, hold, then back home; leaning with the direction.
//         Applied to the bone named "body" (picture characters) or the root bone (rigs), or `motionBone`.
//  customAnimations: { animationName: { keys: [{ bone, time, rotate?, x?, y?, scaleX?, scaleY? }] } } — keyframes
//         (e.g. written by Claude from a description) that replace that animation. rotate: degrees added to the setup
//         pose; x/y: offset (unscaled units); scaleX/Y: multiplier. The animation lasts the game duration.
export function transformSkeleton(skel42, atlasText, { map = {}, scale = 1, game = null, effects = null, motions = null, motionBone = null, customAnimations = null } = {}) {
  const S = loadRuntime('4.2');
  const data = readSkeleton('4.2', skel42, atlasText, scale);
  if (effects) addEffectPoints(S, data, effects, scale);
  if (customAnimations) {
    for (const [name, spec] of Object.entries(customAnimations)) {
      const duration = game?.animations?.find((a) => a.name === name)?.duration;
      const anim = buildKeyframeAnimation(S, data, name, spec?.keys || [], scale, duration);
      if (!anim) continue;
      data.animations = [...data.animations.filter((a) => a.name !== name), anim];
      map = { ...map, [name]: name }; // the game name plays this animation (and gets the game's events)
    }
  }
  const effective = effectiveMap(map, game, data.animations.map((a) => a.name));
  const targets = Object.keys(effective);

  if (game) {
    for (const def of game.eventDefs || []) {
      if (data.findEvent(def.name)) continue;
      const e = new S.EventData(def.name);
      e.intValue = def.int | 0; e.floatValue = def.float || 0; e.stringValue = def.string ?? null;
      e.audioPath = def.audioPath ?? null; e.volume = def.volume ?? 1; e.balance = def.balance ?? 0;
      data.events.push(e);
    }
  }
  const gameAnim = (name) => game?.animations?.find((a) => a.name === name);

  const copies = targets.map((target) => {
    const src = data.findAnimation(effective[target]);
    if (!src) throw new Error(`교체본에 "${effective[target]}" 애니메이션이 없습니다`);
    const g = gameAnim(target);
    if (!g || !g.events?.length) return new S.Animation(target, src.timelines, src.duration);
    const gameNames = new Set(g.events.map((e) => e.name));
    const own = src.timelines.find((t) => t instanceof S.EventTimeline)?.events.filter((e) => !gameNames.has(e.data.name)) || [];
    const copied = g.events.map((ge) => {
      const ev = new S.Event(g.duration > 0 ? (ge.time / g.duration) * src.duration : 0, data.findEvent(ge.name));
      ev.intValue = ge.int | 0; ev.floatValue = ge.float || 0; ev.stringValue = ge.string ?? ev.data.stringValue;
      ev.volume = ge.volume ?? 1; ev.balance = ge.balance ?? 0;
      return ev;
    });
    const all = [...own, ...copied].sort((a, b) => a.time - b.time);
    const et = new S.EventTimeline(all.length);
    all.forEach((e, i) => et.setFrame(i, e));
    return new S.Animation(target, [...src.timelines.filter((t) => !(t instanceof S.EventTimeline)), et], src.duration);
  });
  data.animations = [...data.animations.filter((a) => !targets.includes(a.name)), ...copies];
  for (const [name, pts] of Object.entries(motions || {})) applyMotion(S, data, name, pts, scale, motionBone);
  return new Writer42(S, data).write();
}

function applyMotion(S, data, animName, points, scale, boneName) {
  const anim = data.findAnimation(animName);
  if (!anim || !Array.isArray(points) || points.length < 2) return;
  // Picture characters move their "body" bone; rigs move the whole skeleton via the root bone.
  const bone = boneName === 'root' ? data.bones[0] : data.findBone(boneName || (data.bones.length === 2 && data.findBone('body') ? 'body' : data.bones[0].name));
  if (!bone) return;
  const pts = points.slice(0, 32).map(([x, y]) => [(Number(x) || 0) * scale, (Number(y) || 0) * scale]);
  const d = anim.duration || 1, n = pts.length;
  const lean = (i) => {
    const [ax, ay] = pts[Math.max(0, i - 1)], [bx, by] = pts[Math.max(1, i)];
    const deg = (Math.atan2(by - ay, Math.abs(bx - ax) + 1e-6) * 180) / Math.PI;
    return Math.max(-30, Math.min(30, deg * 0.35));
  };
  const keys = [
    ...pts.map((p, i) => ({ t: (0.5 * d * i) / (n - 1), p, r: lean(i) })),
    { t: 0.62 * d, p: pts[n - 1], r: lean(n - 1) },
    { t: d, p: [0, 0], r: 0 },
  ];
  const moves = (t) => t.boneIndex === bone.index && (t instanceof S.TranslateTimeline || t instanceof S.TranslateXTimeline || t instanceof S.TranslateYTimeline || t instanceof S.RotateTimeline);
  const tr = new S.TranslateTimeline(keys.length, 0, bone.index);
  const rot = new S.RotateTimeline(keys.length, 0, bone.index);
  keys.forEach((k, i) => { tr.setFrame(i, k.t, k.p[0], k.p[1]); rot.setFrame(i, k.t, k.r); });
  anim.timelines = [...anim.timelines.filter((t) => !moves(t)), tr, rot];
  if (typeof anim.setTimelines === 'function') anim.setTimelines(anim.timelines);
}

function buildKeyframeAnimation(S, data, name, keys, scale, targetDuration) {
  const valid = keys.filter((k) => data.findBone(k.bone) && Number.isFinite(Number(k.time)));
  if (!valid.length) return null;
  const specEnd = Math.max(...valid.map((k) => Number(k.time)), 0.001);
  const d = targetDuration > 0 ? targetDuration : specEnd;
  const k = specEnd > d ? d / specEnd : 1; // keys past the game duration are compressed into it; shorter specs hold the last pose
  const tracks = new Map(); // bone|prop → [[t, v...]]
  const push = (bone, prop, t, v) => { const id = `${bone}|${prop}`; if (!tracks.has(id)) tracks.set(id, []); tracks.get(id).push([t, ...v]); };
  for (const key of valid) {
    const t = Number(key.time) * k;
    if (Number.isFinite(key.rotate)) push(key.bone, 'rotate', t, [key.rotate]);
    if (Number.isFinite(key.x) || Number.isFinite(key.y)) push(key.bone, 'translate', t, [(key.x || 0) * scale, (key.y || 0) * scale]);
    if (Number.isFinite(key.scaleX) || Number.isFinite(key.scaleY)) push(key.bone, 'scale', t, [key.scaleX ?? 1, key.scaleY ?? 1]);
  }
  const rest = { rotate: [0], translate: [0, 0], scale: [1, 1] };
  const timelines = [];
  for (const [id, list] of tracks) {
    const [boneName, prop] = id.split('|');
    const bone = data.findBone(boneName).index;
    list.sort((a, b) => a[0] - b[0]);
    if (list[0][0] > 0) list.unshift([0, ...rest[prop]]);
    if (list[list.length - 1][0] < d) list.push([d, ...list[list.length - 1].slice(1)]);
    const T = { rotate: S.RotateTimeline, translate: S.TranslateTimeline, scale: S.ScaleTimeline }[prop];
    const tl = new T(list.length, 0, bone);
    list.forEach((f, i) => tl.setFrame(i, ...f));
    timelines.push(tl);
  }
  // Keep the slots' visuals (attachment/colour/deform/draw order) from the existing animation of that name, if any.
  const old = data.findAnimation(name);
  const keepers = old ? old.timelines.filter((t) => !(t instanceof S.RotateTimeline || t instanceof S.TranslateTimeline || t instanceof S.TranslateXTimeline || t instanceof S.TranslateYTimeline || t instanceof S.ScaleTimeline || t instanceof S.ScaleXTimeline || t instanceof S.ScaleYTimeline || t instanceof S.EventTimeline) && t.getDuration() <= d) : [];
  return new S.Animation(name, [...timelines, ...keepers], d);
}

export const EFFECT_BONE_PREFIX = 'fx_';

function addEffectPoints(S, data, effects, scale) {
  const addBone = (name, p) => {
    const parent = data.findBone(p.bone);
    if (!parent) throw new Error(`이펙트 위치의 기준 뼈 "${p.bone}"가 교체본에 없습니다`);
    const bone = new S.BoneData(data.bones.length, name, parent);
    bone.x = (p.x || 0) * scale;
    bone.y = (p.y || 0) * scale;
    data.bones.push(bone);
    return bone;
  };
  for (const [name, p] of Object.entries(effects.bones || {})) {
    if (!data.findBone(name)) addBone(name, p);
  }
  for (const [name, p] of Object.entries(effects.slots || {})) {
    if (data.findSlot(name)) continue;
    const bone = data.findBone(EFFECT_BONE_PREFIX + name) || addBone(EFFECT_BONE_PREFIX + name, p);
    data.slots.push(new S.SlotData(data.slots.length, name, bone));
  }
}

// Map with fallbacks: a game animation without a choice plays the file's animation of that name if there is one,
// otherwise the idle choice (or the file's idle-like / first animation).
export function effectiveMap(map, game, available) {
  const out = Object.fromEntries(Object.entries(map || {}).filter(([, v]) => v));
  if (!game) return out;
  const fallback = out.idle_loop || available.find((n) => n === 'idle_loop') || available.find((n) => /idle/i.test(n)) || Object.values(out)[0] || available[0];
  for (const g of game.animations) {
    if (out[g.name]) continue;
    if (available.includes(g.name)) out[g.name] = g.name; // the file already has it: keep it (and add the game's events)
    else if (fallback) out[g.name] = fallback;
  }
  return out;
}

export const renameAnimations = (skel42, atlasText, map) => transformSkeleton(skel42, atlasText, { map });

// ---------------------------------------------------------------- binary output

class Out {
  constructor() { this.buf = Buffer.alloc(1 << 16); this.n = 0; }
  ensure(k) { if (this.n + k > this.buf.length) { const b = Buffer.alloc(Math.max(this.buf.length * 2, this.n + k)); this.buf.copy(b, 0, 0, this.n); this.buf = b; } }
  byte(v) { this.ensure(1); this.buf.writeInt8(((v & 0xff) << 24) >> 24, this.n++); }
  ubyte(v) { this.ensure(1); this.buf.writeUInt8(v & 0xff, this.n++); }
  bool(v) { this.byte(v ? 1 : 0); }
  int32(v) { this.ensure(4); this.buf.writeInt32BE(v | 0, this.n); this.n += 4; }
  float(v) { this.ensure(4); this.buf.writeFloatBE(v, this.n); this.n += 4; }
  varint(v, optimizePositive = true) {
    let u = optimizePositive ? v >>> 0 : ((v << 1) ^ (v >> 31)) >>> 0;
    do { let b = u & 0x7f; u >>>= 7; if (u) b |= 0x80; this.ubyte(b); } while (u);
  }
  string(s) {
    if (s === null || s === undefined) return this.varint(0);
    const bytes = Buffer.from(String(s), 'utf8');
    this.varint(bytes.length + 1);
    this.ensure(bytes.length); bytes.copy(this.buf, this.n); this.n += bytes.length;
  }
  bytes() { return this.buf.subarray(0, this.n); }
}

const rgba8888 = (c) => ((Math.round(c.r * 255) << 24) | (Math.round(c.g * 255) << 16) | (Math.round(c.b * 255) << 8) | Math.round(c.a * 255)) | 0;
const rgb888 = (c) => ((Math.round(c.r * 255) << 16) | (Math.round(c.g * 255) << 8) | Math.round(c.b * 255)) | 0;
const u8 = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));

// Recover cubic bezier control points (cx1, cy1, cx2, cy2) from the 9 samples the runtime stores at t = 0.1 .. 0.9.
function bezierControls(samples, off, t1, v1, t2, v2) {
  const solve = (p0, p3, coord) => {
    let saa = 0, sab = 0, sbb = 0, sar = 0, sbr = 0;
    for (let k = 0; k < 9; k++) {
      const t = (k + 1) / 10, it = 1 - t;
      const a = 3 * it * it * t, b = 3 * it * t * t;
      const rem = samples[off + k * 2 + coord] - it * it * it * p0 - t * t * t * p3;
      saa += a * a; sab += a * b; sbb += b * b; sar += a * rem; sbr += b * rem;
    }
    const det = saa * sbb - sab * sab;
    return [(sar * sbb - sbr * sab) / det, (saa * sbr - sab * sar) / det];
  };
  const [cx1, cx2] = solve(t1, t2, 0);
  const [cy1, cy2] = solve(v1, v2, 1);
  return [cx1, cy1, cx2, cy2];
}

export class Writer42 {
  constructor(S, data) {
    this.S = S;
    this.d = data;
    this.strings = [];
    this.stringIndex = new Map();
    this.skins = data.defaultSkin ? [data.defaultSkin, ...data.skins.filter((s) => s !== data.defaultSkin)] : [...data.skins];
  }

  ref(out, s) {
    if (s === null || s === undefined) return out.varint(0);
    if (!this.stringIndex.has(s)) { this.strings.push(s); this.stringIndex.set(s, this.strings.length); }
    out.varint(this.stringIndex.get(s));
  }

  write() {
    const d = this.d;
    const body = new Out();
    this.writeBones(body);
    this.writeSlots(body);
    this.writeConstraints(body);
    this.writeSkins(body);
    this.writeEvents(body);
    body.varint(d.animations.length);
    for (const a of d.animations) { body.string(a.name); this.writeAnimation(body, a); }

    const head = new Out();
    head.int32(0); head.int32(0); // hash
    head.string(OUTPUT_VERSION);
    head.float(d.x || 0); head.float(d.y || 0); head.float(d.width || 0); head.float(d.height || 0);
    head.float(d.referenceScale ?? 100);
    head.bool(false); // nonessential
    head.varint(this.strings.length);
    for (const s of this.strings) head.string(s);
    return Buffer.concat([head.bytes(), body.bytes()]);
  }

  writeBones(o) {
    const bones = this.d.bones;
    o.varint(bones.length);
    bones.forEach((b, i) => {
      o.string(b.name);
      if (i > 0) o.varint(b.parent.index);
      for (const v of [b.rotation, b.x, b.y, b.scaleX, b.scaleY, b.shearX, b.shearY, b.length]) o.float(v);
      o.byte(b.inherit ?? b.transformMode ?? 0);
      o.bool(b.skinRequired);
    });
  }

  writeSlots(o) {
    const slots = this.d.slots;
    o.varint(slots.length);
    for (const s of slots) {
      o.string(s.name);
      o.varint(s.boneData.index);
      o.int32(rgba8888(s.color));
      o.int32(s.darkColor ? rgb888(s.darkColor) : -1);
      this.ref(o, s.attachmentName);
      o.varint(s.blendMode);
    }
  }

  writeConstraints(o) {
    const d = this.d;
    o.varint(d.ikConstraints.length);
    for (const c of d.ikConstraints) {
      o.string(c.name); o.varint(c.order);
      o.varint(c.bones.length); for (const b of c.bones) o.varint(b.index);
      o.varint(c.target.index);
      let flags = 32 | 64;
      if (c.skinRequired) flags |= 1;
      if (c.bendDirection > 0) flags |= 2;
      if (c.compress) flags |= 4;
      if (c.stretch) flags |= 8;
      if (c.uniform) flags |= 16;
      if (c.softness) flags |= 128;
      o.byte(flags);
      o.float(c.mix);
      if (c.softness) o.float(c.softness);
    }
    o.varint(d.transformConstraints.length);
    for (const c of d.transformConstraints) {
      o.string(c.name); o.varint(c.order);
      o.varint(c.bones.length); for (const b of c.bones) o.varint(b.index);
      o.varint(c.target.index);
      o.byte((c.skinRequired ? 1 : 0) | (c.local ? 2 : 0) | (c.relative ? 4 : 0) | 8 | 16 | 32 | 64 | 128);
      for (const v of [c.offsetRotation, c.offsetX, c.offsetY, c.offsetScaleX, c.offsetScaleY]) o.float(v);
      o.byte(1 | 2 | 4 | 8 | 16 | 32 | 64);
      for (const v of [c.offsetShearY, c.mixRotate, c.mixX, c.mixY, c.mixScaleX, c.mixScaleY, c.mixShearY]) o.float(v);
    }
    o.varint(d.pathConstraints.length);
    for (const c of d.pathConstraints) {
      o.string(c.name); o.varint(c.order); o.bool(c.skinRequired);
      o.varint(c.bones.length); for (const b of c.bones) o.varint(b.index);
      o.varint(c.target.index);
      o.byte((c.positionMode & 1) | ((c.spacingMode & 3) << 1) | ((c.rotateMode & 3) << 3) | 128);
      o.float(c.offsetRotation);
      for (const v of [c.position, c.spacing, c.mixRotate, c.mixX, c.mixY]) o.float(v);
    }
    const physics = d.physicsConstraints || [];
    if (physics.length) throw new Error('물리 제약이 있는 4.2 파일은 그대로 사용하세요 (변환 불필요)');
    o.varint(0);
  }

  // ------------------------------------------------------------ skins & attachments

  skinEntries(skin) {
    const bySlot = new Map();
    for (const e of skin.getAttachments()) {
      if (!bySlot.has(e.slotIndex)) bySlot.set(e.slotIndex, []);
      bySlot.get(e.slotIndex).push(e);
    }
    return [...bySlot.entries()].sort((a, b) => a[0] - b[0]);
  }

  writeSkinSlots(o, skin) {
    const slots = this.skinEntries(skin);
    o.varint(slots.length);
    for (const [slotIndex, entries] of slots) {
      o.varint(slotIndex);
      o.varint(entries.length);
      for (const e of entries) { this.ref(o, e.name); this.writeAttachment(o, e.name, e.attachment, slotIndex); }
    }
  }

  writeSkins(o) {
    const d = this.d;
    if (d.defaultSkin && d.defaultSkin.getAttachments().length) this.writeSkinSlots(o, d.defaultSkin);
    else o.varint(0);
    const others = this.skins.filter((s) => s !== d.defaultSkin);
    if (d.defaultSkin && !d.defaultSkin.getAttachments().length) {
      // The reader drops an empty default skin, so indices of the other skins shift down by one.
      this.skins = others;
    }
    o.varint(others.length);
    for (const skin of others) {
      o.string(skin.name);
      o.varint(skin.bones.length); for (const b of skin.bones) o.varint(b.index);
      const S = this.S;
      const byType = (cls, list) => skin.constraints.filter((c) => c instanceof cls).map((c) => list.indexOf(c));
      for (const [cls, list] of [[S.IkConstraintData, d.ikConstraints], [S.TransformConstraintData, d.transformConstraints], [S.PathConstraintData, d.pathConstraints]]) {
        const idx = byType(cls, list);
        o.varint(idx.length); for (const i of idx) o.varint(i);
      }
      o.varint(0); // physics constraints
      this.writeSkinSlots(o, skin);
    }
  }

  writeSequence(o, seq) {
    o.varint(seq.regions.length); o.varint(seq.start); o.varint(seq.digits); o.varint(seq.setupIndex);
  }

  writeVertices(o, a) {
    const vertexCount = a.worldVerticesLength >> 1;
    o.varint(vertexCount);
    if (!a.bones) { for (const v of a.vertices) o.float(v); return; }
    for (let b = 0, w = 0; b < a.bones.length;) {
      const count = a.bones[b++];
      o.varint(count);
      for (let k = 0; k < count; k++, w += 3) {
        o.varint(a.bones[b++]);
        o.float(a.vertices[w]); o.float(a.vertices[w + 1]); o.float(a.vertices[w + 2]);
      }
    }
  }

  findAttachment(target) {
    for (let s = 0; s < this.skins.length; s++) {
      for (const e of this.skins[s].getAttachments()) if (e.attachment === target) return { skinIndex: s, slotIndex: e.slotIndex, name: e.name };
    }
    throw new Error(`첨부를 스킨에서 찾을 수 없습니다: ${target.name}`);
  }

  writeAttachment(o, key, a, slotIndex) {
    const S = this.S;
    const nameFlag = a.name !== key ? 8 : 0;
    const writeName = () => { if (nameFlag) this.ref(o, a.name); };
    const white = (c) => c.r === 1 && c.g === 1 && c.b === 1 && c.a === 1;

    if (a instanceof S.RegionAttachment) {
      let flags = 0 | nameFlag;
      const hasPath = a.path && a.path !== a.name;
      if (hasPath) flags |= 16;
      if (!white(a.color)) flags |= 32;
      if (a.sequence) flags |= 64;
      if (a.rotation) flags |= 128;
      o.byte(flags); writeName();
      if (hasPath) this.ref(o, a.path);
      if (flags & 32) o.int32(rgba8888(a.color));
      if (a.sequence) this.writeSequence(o, a.sequence);
      if (a.rotation) o.float(a.rotation);
      for (const v of [a.x, a.y, a.scaleX, a.scaleY, a.width, a.height]) o.float(v);
      return;
    }
    if (a instanceof S.MeshAttachment) {
      const parent = a.getParentMesh();
      const hasPath = a.path && a.path !== a.name;
      if (parent) {
        let flags = 3 | nameFlag;
        if (hasPath) flags |= 16;
        if (!white(a.color)) flags |= 32;
        if (a.sequence) flags |= 64;
        if (a.timelineAttachment === parent || (a.timelineAttachment === undefined && a.deformAttachment === parent)) flags |= 128;
        o.byte(flags); writeName();
        if (hasPath) this.ref(o, a.path);
        if (flags & 32) o.int32(rgba8888(a.color));
        if (a.sequence) this.writeSequence(o, a.sequence);
        const p = this.findAttachment(parent);
        o.varint(p.skinIndex);
        this.ref(o, p.name);
        return;
      }
      let flags = 2 | nameFlag;
      if (hasPath) flags |= 16;
      if (!white(a.color)) flags |= 32;
      if (a.sequence) flags |= 64;
      if (a.bones) flags |= 128;
      o.byte(flags); writeName();
      if (hasPath) this.ref(o, a.path);
      if (flags & 32) o.int32(rgba8888(a.color));
      if (a.sequence) this.writeSequence(o, a.sequence);
      o.varint(a.hullLength >> 1);
      this.writeVertices(o, a);
      for (const v of a.regionUVs) o.float(v);
      for (const t of a.triangles) o.varint(t);
      return;
    }
    if (a instanceof S.ClippingAttachment) {
      o.byte(6 | nameFlag | (a.bones ? 16 : 0)); writeName();
      o.varint(a.endSlot ? a.endSlot.index : 0);
      this.writeVertices(o, a);
      return;
    }
    if (a instanceof S.PathAttachment) {
      o.byte(4 | nameFlag | (a.closed ? 16 : 0) | (a.constantSpeed ? 32 : 0) | (a.bones ? 64 : 0)); writeName();
      this.writeVertices(o, a);
      for (const l of a.lengths) o.float(l);
      return;
    }
    if (a instanceof S.PointAttachment) {
      o.byte(5 | nameFlag); writeName();
      o.float(a.rotation); o.float(a.x); o.float(a.y);
      return;
    }
    if (a instanceof S.BoundingBoxAttachment) {
      o.byte(1 | nameFlag | (a.bones ? 16 : 0)); writeName();
      this.writeVertices(o, a);
      return;
    }
    throw new Error(`지원하지 않는 첨부 종류입니다: ${a.constructor.name} (${key}, slot ${slotIndex})`);
  }

  writeEvents(o) {
    o.varint(this.d.events.length);
    for (const e of this.d.events) {
      o.string(e.name); o.varint(e.intValue | 0, false); o.float(e.floatValue); o.string(e.stringValue); o.string(e.audioPath || null);
      if (e.audioPath) { o.float(e.volume); o.float(e.balance); }
    }
  }

  // ------------------------------------------------------------ animations

  bezierCount(t) { return (t.curves.length - t.getFrameCount()) / BEZIER_SIZE; }

  // Curve byte (+ bezier control points for `values` channels) for the segment starting at `frame`.
  writeCurve(o, t, frame, values) {
    const c = t.curves[frame];
    if (c === CURVE_LINEAR) return o.byte(CURVE_LINEAR);
    if (c === CURVE_STEPPED) return o.byte(CURVE_STEPPED);
    o.byte(CURVE_BEZIER);
    const entries = t.getFrameEntries();
    const t1 = t.frames[frame * entries], t2 = t.frames[(frame + 1) * entries];
    values.forEach(([v1, v2], k) => {
      for (const v of bezierControls(t.curves, c - 2 + k * BEZIER_SIZE, t1, v1, t2, v2)) o.float(v);
    });
  }

  // Generic curve timeline: values per frame are frames[i*entries + 1 .. 1+count], each written via `put`.
  writeCurveFrames(o, t, count, put, valueOf = (f, k) => t.frames[f * t.getFrameEntries() + 1 + k]) {
    const n = t.getFrameCount(), entries = t.getFrameEntries();
    for (let f = 0; f < n; f++) {
      o.float(t.frames[f * entries]);
      for (let k = 0; k < count; k++) put(valueOf(f, k));
      if (f > 0) this.writeCurve(o, t, f - 1, Array.from({ length: count }, (_, k) => [valueOf(f - 1, k), valueOf(f, k)]));
    }
  }

  writeAnimation(o, anim) {
    const S = this.S;
    const tl = anim.timelines;
    o.varint(tl.length);

    // Slot timelines.
    const slotTypes = [[S.AttachmentTimeline, 0], [S.RGBATimeline, 1], [S.RGBTimeline, 2], [S.RGBA2Timeline, 3], [S.RGB2Timeline, 4], [S.AlphaTimeline, 5]];
    const slotType = (t) => slotTypes.find(([cls]) => cls && t instanceof cls)?.[1];
    this.grouped(o, tl.filter((t) => slotType(t) !== undefined), (t) => t.slotIndex, (t) => {
      const type = slotType(t);
      o.byte(type); o.varint(t.getFrameCount());
      if (type === 0) {
        for (let f = 0; f < t.getFrameCount(); f++) { o.float(t.frames[f]); this.ref(o, t.attachmentNames[f]); }
        return;
      }
      o.varint(this.bezierCount(t));
      const channels = { 1: 4, 2: 3, 3: 7, 4: 6, 5: 1 }[type];
      this.writeCurveFrames(o, t, channels, (v) => o.ubyte(u8(v)));
    });

    // Bone timelines.
    const boneTypes = [[S.RotateTimeline, 0, 1], [S.TranslateTimeline, 1, 2], [S.TranslateXTimeline, 2, 1], [S.TranslateYTimeline, 3, 1], [S.ScaleTimeline, 4, 2], [S.ScaleXTimeline, 5, 1], [S.ScaleYTimeline, 6, 1], [S.ShearTimeline, 7, 2], [S.ShearXTimeline, 8, 1], [S.ShearYTimeline, 9, 1], [S.InheritTimeline, 10, 0]];
    const boneType = (t) => boneTypes.find(([cls]) => cls && t instanceof cls);
    this.grouped(o, tl.filter((t) => boneType(t)), (t) => t.boneIndex, (t) => {
      const [, type, channels] = boneType(t);
      o.byte(type); o.varint(t.getFrameCount());
      if (type === 10) { for (let f = 0; f < t.getFrameCount(); f++) { o.float(t.frames[f * 2]); o.byte(t.frames[f * 2 + 1]); } return; }
      o.varint(this.bezierCount(t));
      this.writeCurveFrames(o, t, channels, (v) => o.float(v));
    });

    // IK constraint timelines (not grouped).
    const ik = tl.filter((t) => t instanceof S.IkConstraintTimeline);
    o.varint(ik.length);
    for (const t of ik) {
      const n = t.getFrameCount(), E = t.getFrameEntries(), F = t.frames;
      o.varint(t.constraintIndex ?? t.ikConstraintIndex); o.varint(n); o.varint(this.bezierCount(t));
      for (let f = 0; f < n; f++) {
        const time = F[f * E], mix = F[f * E + 1], soft = F[f * E + 2];
        let flags = (mix !== 0 ? 1 : 0) | (mix !== 0 && mix !== 1 ? 2 : 0) | (soft !== 0 ? 4 : 0) | (F[f * E + 3] > 0 ? 8 : 0) | (F[f * E + 4] ? 16 : 0) | (F[f * E + 5] ? 32 : 0);
        if (f > 0) { const c = t.curves[f - 1]; if (c === CURVE_STEPPED) flags |= 64; else if (c >= CURVE_BEZIER) flags |= 128; }
        o.byte(flags); o.float(time);
        if (flags & 2) o.float(mix);
        if (flags & 4) o.float(soft);
        if (flags & 128) {
          const pm = F[(f - 1) * E + 1], ps = F[(f - 1) * E + 2], c = t.curves[f - 1];
          for (const [k, v1, v2] of [[0, pm, mix], [1, ps, soft]]) for (const v of bezierControls(t.curves, c - 2 + k * BEZIER_SIZE, F[(f - 1) * E], v1, time, v2)) o.float(v);
        }
      }
    }

    // Transform constraint timelines.
    const tc = tl.filter((t) => t instanceof S.TransformConstraintTimeline);
    o.varint(tc.length);
    for (const t of tc) {
      o.varint(t.constraintIndex ?? t.transformConstraintIndex); o.varint(t.getFrameCount()); o.varint(this.bezierCount(t));
      this.writeCurveFrames(o, t, 6, (v) => o.float(v));
    }

    // Path constraint timelines (grouped by constraint).
    const pathTypes = [[S.PathConstraintPositionTimeline, 0, 1], [S.PathConstraintSpacingTimeline, 1, 1], [S.PathConstraintMixTimeline, 2, 3]];
    const pathType = (t) => pathTypes.find(([cls]) => cls && t instanceof cls);
    this.grouped(o, tl.filter((t) => pathType(t)), (t) => t.constraintIndex ?? t.pathConstraintIndex, (t) => {
      const [, type, channels] = pathType(t);
      o.byte(type); o.varint(t.getFrameCount()); o.varint(this.bezierCount(t));
      this.writeCurveFrames(o, t, channels, (v) => o.float(v));
    });

    o.varint(0); // physics timelines

    // Deform and sequence timelines: skin -> slot -> attachment.
    const att = tl.filter((t) => t instanceof S.DeformTimeline || (S.SequenceTimeline && t instanceof S.SequenceTimeline));
    const tree = new Map();
    for (const t of att) {
      const loc = this.findAttachment(t.attachment);
      if (!tree.has(loc.skinIndex)) tree.set(loc.skinIndex, new Map());
      const slots = tree.get(loc.skinIndex);
      if (!slots.has(t.slotIndex)) slots.set(t.slotIndex, []);
      slots.get(t.slotIndex).push({ t, name: loc.name });
    }
    o.varint(tree.size);
    for (const [skinIndex, slots] of tree) {
      o.varint(skinIndex); o.varint(slots.size);
      for (const [slotIndex, list] of slots) {
        o.varint(slotIndex); o.varint(list.length);
        for (const { t, name } of list) { this.ref(o, name); this.writeAttachmentTimeline(o, t); }
      }
    }

    // Draw order.
    const dot = tl.find((t) => t instanceof S.DrawOrderTimeline);
    if (!dot) o.varint(0);
    else {
      o.varint(dot.getFrameCount());
      for (let f = 0; f < dot.getFrameCount(); f++) {
        o.float(dot.frames[f]);
        const order = dot.drawOrders[f];
        const changes = [];
        if (order) order.forEach((slotIndex, pos) => { if (pos !== slotIndex) changes.push([slotIndex, pos - slotIndex]); });
        changes.sort((a, b) => a[0] - b[0]);
        o.varint(changes.length);
        for (const [slotIndex, offset] of changes) { o.varint(slotIndex); o.varint(offset); }
      }
    }

    // Events.
    const et = tl.find((t) => t instanceof S.EventTimeline);
    if (!et) o.varint(0);
    else {
      o.varint(et.events.length);
      for (const e of et.events) {
        o.float(e.time); o.varint(this.d.events.indexOf(e.data));
        o.varint(e.intValue | 0, false); o.float(e.floatValue); o.string(e.stringValue);
        if (e.data.audioPath) { o.float(e.volume); o.float(e.balance); }
      }
    }
  }

  writeAttachmentTimeline(o, t) {
    const S = this.S;
    if (S.SequenceTimeline && t instanceof S.SequenceTimeline) {
      o.byte(1); o.varint(t.getFrameCount());
      for (let f = 0; f < t.getFrameCount(); f++) { o.float(t.frames[f * 3]); o.int32(t.frames[f * 3 + 1]); o.float(t.frames[f * 3 + 2]); }
      return;
    }
    const a = t.attachment, weighted = !!a.bones, setup = a.vertices;
    o.byte(0); o.varint(t.getFrameCount()); o.varint(this.bezierCount(t));
    // Order matches the reader: time0, deform0, then (time[f+1], curve[f], deform[f+1]) ...
    const last = t.getFrameCount() - 1;
    o.float(t.frames[0]);
    for (let f = 0; f <= last; f++) {
      if (f > 0) { o.float(t.frames[f]); this.writeCurve(o, t, f - 1, [[0, 1]]); }
      const v = t.vertices[f];
      const delta = Array.from(v, (x, i) => (weighted ? x : x - setup[i]));
      let start = 0, end = delta.length;
      while (start < end && delta[start] === 0) start++;
      while (end > start && delta[end - 1] === 0) end--;
      if (start === end) o.varint(0);
      else { o.varint(end - start); o.varint(start); for (let i = start; i < end; i++) o.float(delta[i]); }
    }
  }

  // Timelines grouped by an owner index: count of owners, then (owner, count, timelines...).
  grouped(o, list, ownerOf, writeOne) {
    const groups = new Map();
    for (const t of list) { const k = ownerOf(t); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
    o.varint(groups.size);
    for (const [owner, ts] of groups) { o.varint(owner); o.varint(ts.length); for (const t of ts) writeOne(t); }
  }
}
