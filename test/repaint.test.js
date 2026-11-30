import { test } from 'node:test';
import assert from 'node:assert/strict';
import { triangleAffine, invertAffine, applyAffine, regionQuadUV } from '../web/views/repaint-core.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('triangleAffine maps three source points onto three destination points', () => {
  const src = [[0, 0], [10, 0], [0, 10]], dst = [[5, 5], [5, 25], [-15, 5]]; // rotate 90° ×2 then move
  const m = triangleAffine(src, dst);
  src.forEach((p, i) => { const q = applyAffine(m, p); close(q[0], dst[i][0]); close(q[1], dst[i][1]); });
  const inv = invertAffine(m);
  dst.forEach((p, i) => { const q = applyAffine(inv, p); close(q[0], src[i][0]); close(q[1], src[i][1]); });
});

test('regionQuadUV gives the upright-crop corners for each attachment vertex', () => {
  // RegionAttachment vertex order: BL, TL, TR, BR. Upright crop space: x right, y down, w × h.
  assert.deepEqual(regionQuadUV(40, 20), [[0, 20], [0, 0], [40, 0], [40, 20]]);
});

import { meshUVToCrop } from '../web/views/repaint-core.js';

test('meshUVToCrop maps normalized mesh UVs into the trimmed upright crop', () => {
  const r = { w: 26, h: 35, ox: 0, oy: 1, ow: 26, oh: 36 }; // 1px trimmed at the bottom
  assert.deepEqual(meshUVToCrop(0, 0, r), [0, 0]);
  assert.deepEqual(meshUVToCrop(1, 1, r), [26, 36]);
  const r2 = { w: 10, h: 10, ox: 5, oy: 0, ow: 20, oh: 30 }; // trimmed left 5, top 20
  assert.deepEqual(meshUVToCrop(0.25, 2 / 3, r2), [0, 0]);
});
