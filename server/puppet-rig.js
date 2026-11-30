// Puppet rig: one picture + joint positions → a Spine 4.2 skeleton whose bones follow the joints and a single
// weighted mesh covering the picture (puppet warp). No cutting into parts, so nothing behind needs painting.
import path from 'node:path';
import { loadRuntime } from './spine-runtimes.js';
import { Writer42 } from './spine-convert.js';
import { motionFor } from './sprite-rig.js';

export const JOINTS = ['head', 'neck', 'pelvis', 'shoulder_l', 'elbow_l', 'hand_l', 'shoulder_r', 'elbow_r', 'hand_r',
  'hip_l', 'knee_l', 'foot_l', 'hip_r', 'knee_r', 'foot_r', 'weapon_tip'];

const base = (file) => path.posix.basename(file, path.posix.extname(file));

/**
 * image: { name, width, height }; joints: { name: [x, y] } in image pixels (y down), "_l" = screen left;
 * mask: { cols, rows, cells: 0/1 row-major from the top } marking grid cells the picture covers; game: animations.
 */
export function buildPuppetSkeleton({ image, joints, mask, game = null }) {
  const J = Object.fromEntries(Object.entries(joints || {}).filter(([, p]) => Array.isArray(p) && p.every(Number.isFinite)));
  if (!J.pelvis || !J.neck) throw new Error('골반(pelvis)과 목(neck) 위치는 꼭 필요합니다');
  const S = loadRuntime('4.2');
  const feet = ['foot_l', 'foot_r'].filter((k) => J[k]).map((k) => J[k][1]);
  const ox = J.pelvis[0], oy = feet.length ? Math.max(...feet) : image.height;
  const W = ([x, y]) => [x - ox, oy - y]; // image px → world (y up, origin on the ground under the pelvis)

  const data = new S.SkeletonData();
  data.referenceScale = 100;
  const world = new Map(); // bone name → { x, y, a (radians), len }
  const add = (name, parentName, start, end, len) => {
    const parent = parentName ? data.findBone(parentName) : null;
    const b = new S.BoneData(data.bones.length, name, parent);
    const [sx, sy] = start;
    const a = end ? Math.atan2(end[1] - sy, end[0] - sx) : 0;
    const length = end ? Math.hypot(end[0] - sx, end[1] - sy) : len || 0;
    if (parent) {
      const p = world.get(parentName), dx = sx - p.x, dy = sy - p.y, c = Math.cos(-p.a), s = Math.sin(-p.a);
      b.x = dx * c - dy * s; b.y = dx * s + dy * c;
      b.rotation = ((a - p.a) * 180) / Math.PI;
    } else { b.x = sx; b.y = sy; b.rotation = (a * 180) / Math.PI; }
    b.length = length;
    data.bones.push(b);
    world.set(name, { x: sx, y: sy, a, len: length });
    return b;
  };
  const w = (k) => (J[k] ? W(J[k]) : null);

  add('root', null, [0, 0]);
  add('hips', 'root', w('pelvis'));
  add('spine', 'hips', w('pelvis'), w('neck'));
  add('head', 'spine', w('neck'), J.head ? [2 * w('head')[0] - w('neck')[0], 2 * w('head')[1] - w('neck')[1]] : null, 40);
  for (const s of ['l', 'r']) {
    if (J[`shoulder_${s}`] && J[`elbow_${s}`]) {
      add(`upper_arm_${s}`, 'spine', w(`shoulder_${s}`), w(`elbow_${s}`));
      if (J[`hand_${s}`]) {
        add(`forearm_${s}`, `upper_arm_${s}`, w(`elbow_${s}`), w(`hand_${s}`));
        const f = world.get(`forearm_${s}`);
        add(`hand_${s}`, `forearm_${s}`, w(`hand_${s}`), [w(`hand_${s}`)[0] + Math.cos(f.a) * f.len * 0.25, w(`hand_${s}`)[1] + Math.sin(f.a) * f.len * 0.25]);
      }
    }
    if (J[`hip_${s}`] && J[`knee_${s}`]) {
      add(`thigh_${s}`, 'hips', w(`hip_${s}`), w(`knee_${s}`));
      if (J[`foot_${s}`]) {
        add(`shin_${s}`, `thigh_${s}`, w(`knee_${s}`), w(`foot_${s}`));
        add(`foot_${s}`, `shin_${s}`, w(`foot_${s}`), [w(`foot_${s}`)[0] + 15, w(`foot_${s}`)[1]]);
      }
    }
  }
  if (J.weapon_tip) {
    const hands = ['hand_l', 'hand_r'].filter((h) => data.findBone(h));
    const tip = w('weapon_tip');
    const grip = hands.sort((a, b) => Math.hypot(world.get(a).x - tip[0], world.get(a).y - tip[1]) - Math.hypot(world.get(b).x - tip[0], world.get(b).y - tip[1]))[0];
    if (grip) add('weapon', grip, [world.get(grip).x, world.get(grip).y], tip);
  }

  // Grid mesh over the masked cells; vertices weighted to the nearest bones (distance to the bone segment).
  const { cols, rows, cells } = mask;
  const cw = image.width / cols, ch = image.height / rows;
  const index = new Map(), uvs = [], px = [];
  const vert = (i, j) => {
    const key = j * (cols + 1) + i;
    if (!index.has(key)) { index.set(key, px.length); px.push([i * cw, j * ch]); uvs.push((i * cw) / image.width, (j * ch) / image.height); }
    return index.get(key);
  };
  const triangles = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    if (!cells[j * cols + i]) continue;
    const a = vert(i, j), b = vert(i + 1, j), c = vert(i + 1, j + 1), d = vert(i, j + 1);
    triangles.push(a, b, c, a, c, d);
  }
  if (!triangles.length) throw new Error('그림이 덮는 영역(마스크)이 비어 있습니다');

  const deformers = data.bones.filter((b) => b.name !== 'root' && b.name !== 'hips');
  const segDist = (x, y, b) => {
    const p = world.get(b.name), ex = p.x + Math.cos(p.a) * p.len, ey = p.y + Math.sin(p.a) * p.len;
    const dx = ex - p.x, dy = ey - p.y, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((x - p.x) * dx + (y - p.y) * dy) / l2)) : 0;
    return Math.hypot(x - (p.x + t * dx), y - (p.y + t * dy));
  };
  const bonesArr = [], verts = [];
  for (const [ix, iy] of px) {
    const [x, y] = W([ix, iy]);
    const near = deformers.map((b) => ({ b, d: segDist(x, y, b) })).sort((m, n) => m.d - n.d).slice(0, 3);
    const raw = near.map(({ d }) => 1 / (d + 4) ** 3), sum = raw.reduce((s, v) => s + v, 0);
    bonesArr.push(near.length);
    near.forEach(({ b }, k) => {
      const p = world.get(b.name), dx = x - p.x, dy = y - p.y, c = Math.cos(-p.a), s = Math.sin(-p.a);
      bonesArr.push(b.index);
      verts.push(dx * c - dy * s, dx * s + dy * c, raw[k] / sum);
    });
  }

  const slot = new S.SlotData(0, 'body', data.findBone('root'));
  const name = base(image.name);
  slot.attachmentName = name;
  data.slots.push(slot);
  const mesh = new S.MeshAttachment(name, name);
  mesh.bones = bonesArr;
  mesh.vertices = verts;
  mesh.worldVerticesLength = px.length * 2;
  mesh.regionUVs = uvs;
  mesh.triangles = triangles;
  // The binary format infers the triangle count from the hull size: hull = 2V - 2 - T.
  mesh.hullLength = Math.max(0, 2 * px.length - 2 - triangles.length / 3) * 2;
  mesh.width = image.width; mesh.height = image.height;
  const skin = new S.Skin('default');
  skin.setAttachment(0, name, mesh);
  data.skins.push(skin);
  data.defaultSkin = skin;
  data.width = image.width; data.height = image.height;

  // Simple starting motions (whole body via "hips"); "말로 동작 만들기" replaces them per animation.
  for (const g of game?.animations?.length ? game.animations : [{ name: 'idle_loop', duration: 2 }]) {
    const d = g.duration > 0 ? g.duration : 1, m = motionFor(g.name), tl = [], k = image.height / 800, hips = 1;
    if (m.translate) { const t = new S.TranslateTimeline(m.translate.length, 0, hips); m.translate.forEach(([f, x, y], i) => t.setFrame(i, f * d, x * k, y * k)); tl.push(t); }
    if (m.rotate) { const t = new S.RotateTimeline(m.rotate.length, 0, hips); m.rotate.forEach(([f, v], i) => t.setFrame(i, f * d, v)); tl.push(t); }
    if (m.scale) { const t = new S.ScaleTimeline(m.scale.length, 0, 2); m.scale.forEach(([f, x, y], i) => t.setFrame(i, f * d, x, y)); tl.push(t); }
    if (m.alpha) { const t = new S.AlphaTimeline(m.alpha.length, 0, 0); m.alpha.forEach(([f, v], i) => t.setFrame(i, f * d, v)); tl.push(t); }
    if (m.tint) { const t = new S.RGBATimeline(m.tint.length, 0, 0); m.tint.forEach(([f, r, gg, b], i) => t.setFrame(i, f * d, r, gg, b, 1)); tl.push(t); }
    data.animations.push(new S.Animation(g.name, tl, d));
  }

  const atlasText = `${image.name}\nsize:${image.width},${image.height}\nfilter:Linear,Linear\n${name}\nbounds:0,0,${image.width},${image.height}\n`;
  return { skel: new Writer42(S, data).write(), atlasText, bones: data.bones.map((b) => b.name) };
}
