import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPuppetSkeleton, JOINTS } from '../server/puppet-rig.js';
import { loadRuntime, readSkeleton } from '../server/spine-runtimes.js';

// A 200×400 figure facing right; joints in image pixels (y down).
const joints = {
  head: [100, 50], neck: [100, 90], pelvis: [100, 200],
  shoulder_l: [80, 100], elbow_l: [70, 150], hand_l: [65, 195],
  shoulder_r: [120, 100], elbow_r: [140, 140], hand_r: [160, 170],
  hip_l: [90, 210], knee_l: [85, 300], foot_l: [80, 390],
  hip_r: [110, 210], knee_r: [120, 300], foot_r: [125, 390],
  weapon_tip: [190, 60],
};
const cols = 10, rows = 20;
const mask = { cols, rows, cells: Array.from({ length: cols * rows }, (_, i) => (i % cols > 1 && i % cols < 8 ? 1 : 0)) };
const GAME = { animations: [{ name: 'idle_loop', duration: 2, events: [] }, { name: 'attack', duration: 1.1, events: [] }] };
const image = { name: 'girl.png', width: 200, height: 400 };

test('bones follow the joints (root on the ground under the pelvis)', () => {
  const S = loadRuntime('4.2');
  const { skel, atlasText } = buildPuppetSkeleton({ image, joints, mask, game: GAME });
  const d = readSkeleton('4.2', skel, atlasText);
  for (const n of ['root', 'hips', 'spine', 'head', 'upper_arm_l', 'forearm_l', 'hand_l', 'upper_arm_r', 'forearm_r', 'hand_r', 'thigh_l', 'shin_l', 'foot_l', 'thigh_r', 'shin_r', 'foot_r', 'weapon']) assert.ok(d.findBone(n), n);
  const sk = new S.Skeleton(d); sk.setToSetupPose(); sk.updateWorldTransform(S.Physics.update);
  const at = (name) => { const b = sk.findBone(name); return [b.worldX, b.worldY]; };
  const w = ([x, y]) => [x - 100, 390 - y]; // origin: pelvis x, lowest foot y
  for (const [bone, joint] of [['forearm_l', 'elbow_l'], ['hand_r', 'hand_r'], ['shin_r', 'knee_r'], ['head', 'neck'], ['weapon', 'hand_r']]) {
    const [ex, ey] = w(joints[joint]), [gx, gy] = at(bone);
    assert.ok(Math.hypot(ex - gx, ey - gy) < 1e-3, `${bone} at ${joint}`);
  }
  assert.deepEqual(JOINTS.slice(0, 3), ['head', 'neck', 'pelvis']);
});

test('a weighted mesh covers the masked cells and lands on the image pixels in setup pose', () => {
  const S = loadRuntime('4.2');
  const { skel, atlasText } = buildPuppetSkeleton({ image, joints, mask, game: GAME });
  const d = readSkeleton('4.2', skel, atlasText);
  const sk = new S.Skeleton(d); sk.setToSetupPose(); sk.updateWorldTransform(S.Physics.update);
  const slot = sk.findSlot('body'), mesh = slot.getAttachment();
  assert.ok(mesh instanceof S.MeshAttachment && mesh.bones, 'weighted mesh');
  assert.equal(mesh.triangles.length / 3, 2 * mask.cells.filter(Boolean).length);
  const world = new Array(mesh.worldVerticesLength);
  mesh.computeWorldVertices(slot, 0, mesh.worldVerticesLength, world, 0, 2);
  for (let i = 0; i < world.length; i += 2) {
    const px = mesh.regionUVs[i] * 200, py = mesh.regionUVs[i + 1] * 400;
    assert.ok(Math.abs(world[i] - (px - 100)) < 1e-2 && Math.abs(world[i + 1] - (390 - py)) < 1e-2, `vertex ${i / 2}`);
  }
});

test('every game animation exists; missing joints just drop that limb', () => {
  const partial = { ...joints }; delete partial.weapon_tip; delete partial.elbow_l; delete partial.hand_l;
  const { skel, atlasText } = buildPuppetSkeleton({ image, joints: partial, mask, game: GAME });
  const d = readSkeleton('4.2', skel, atlasText);
  assert.ok(d.findAnimation('idle_loop') && d.findAnimation('attack'));
  assert.equal(d.findBone('weapon'), null);
  assert.equal(d.findBone('forearm_l'), null);
  assert.throws(() => buildPuppetSkeleton({ image, joints: { head: [1, 1] }, mask, game: GAME }), /골반|목/);
});
