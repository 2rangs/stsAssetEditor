// Geometry for "repaint": mapping between a part's upright texture space and where it lands in a rendered image.
// Affine matrix [a, b, c, d, e, f] maps (x, y) → (a·x + c·y + e, b·x + d·y + f) — the canvas setTransform order.

export function applyAffine([a, b, c, d, e, f], [x, y]) {
  return [a * x + c * y + e, b * x + d * y + f];
}

export function invertAffine([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

// The affine transform taking triangle src (3 points) onto triangle dst.
export function triangleAffine([[x0, y0], [x1, y1], [x2, y2]], [[u0, v0], [u1, v1], [u2, v2]]) {
  const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  const a = ((u1 - u0) * (y2 - y0) - (u2 - u0) * (y1 - y0)) / det;
  const c = ((u2 - u0) * (x1 - x0) - (u1 - u0) * (x2 - x0)) / det;
  const b = ((v1 - v0) * (y2 - y0) - (v2 - v0) * (y1 - y0)) / det;
  const d = ((v2 - v0) * (x1 - x0) - (v1 - v0) * (x2 - x0)) / det;
  return [a, b, c, d, u0 - a * x0 - c * y0, v0 - b * x0 - d * y0];
}

// Upright crop-space corners (x right, y down) for RegionAttachment vertices in order BL, TL, TR, BR.
export function regionQuadUV(w, h) {
  return [[0, h], [0, 0], [w, 0], [w, h]];
}

// Mesh regionUVs are normalized over the original (untrimmed) image, v down; the crop is the trimmed part.
export function meshUVToCrop(u, v, r) {
  return [u * r.ow - r.ox, v * r.oh - (r.oh - r.oy - r.h)];
}
