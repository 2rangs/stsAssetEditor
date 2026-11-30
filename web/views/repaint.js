// Repaint: render the character in a pose with our own 2D renderer (so we know exactly where every part
// lands), let an image model redraw that picture, then cut the new picture back into the parts — only
// where each part is visible in front — and write it into the atlas pages. Skeleton and animations stay.
import { triangleAffine, invertAffine, regionQuadUV, meshUVToCrop } from './repaint-core.js';
import { cropRegion, composePage } from './partsmap.js';

const S = () => window.spine;

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

// Textured attachments in draw order with their screen triangles and crop-space triangles.
function partsInPose(skeleton, regionsByName, toPx) {
  const out = [];
  const verts = [];
  for (const slot of skeleton.drawOrder) {
    const a = slot.getAttachment();
    const r = a?.region && regionsByName.get(a.region.name);
    if (!r || slot.color.a <= 0 || !slot.bone.active) continue;
    const tris = [];
    if (a instanceof S().RegionAttachment) {
      verts.length = 8;
      a.computeWorldVertices(slot, verts, 0, 2);
      const px = [0, 2, 4, 6].map((i) => toPx(verts[i], verts[i + 1]));
      const uv = regionQuadUV(r.w, r.h);
      tris.push([[px[0], px[1], px[2]], [uv[0], uv[1], uv[2]]], [[px[0], px[2], px[3]], [uv[0], uv[2], uv[3]]]);
    } else if (a instanceof S().MeshAttachment) {
      verts.length = a.worldVerticesLength;
      a.computeWorldVertices(slot, 0, a.worldVerticesLength, verts, 0, 2);
      const uvs = a.regionUVs, t = a.triangles;
      for (let i = 0; i < t.length; i += 3) {
        const idx = [t[i], t[i + 1], t[i + 2]];
        tris.push([idx.map((v) => toPx(verts[v * 2], verts[v * 2 + 1])), idx.map((v) => meshUVToCrop(uvs[v * 2], uvs[v * 2 + 1], r))]);
      }
    } else continue;
    out.push({ slot, attachment: a, region: r, tris, alpha: slot.color.a, blend: slot.data.blendMode | 0 });
  }
  return out;
}

// Draw `src` (crop space) onto ctx through the part's triangles (crop → screen).
function drawThroughTriangles(ctx, src, tris, toScreen = true) {
  for (const [scr, uv] of tris) {
    const [from, to] = toScreen ? [uv, scr] : [scr, uv];
    ctx.save();
    ctx.beginPath();
    // Grow the clip triangle by ~0.5px around its centroid to hide seams between triangles.
    const cx = (to[0][0] + to[1][0] + to[2][0]) / 3, cy = (to[0][1] + to[1][1] + to[2][1]) / 3;
    to.forEach(([x, y], i) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1, g = 0.6 / l; (i ? ctx.lineTo : ctx.moveTo).call(ctx, x + dx * g, y + dy * g); });
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(...triangleAffine(from, to));
    ctx.drawImage(src, 0, 0);
    ctx.restore();
  }
}

/**
 * Render a pose. skeleton: posed spine Skeleton (world transforms updated). pages: Map(pageName → HTMLImageElement).
 * regions: parsed atlas pages. Returns { canvas, parts, crops } sized width × height with the character fitted in.
 */
export function renderPose(skeleton, pages, atlasPages, width, height, { background = null, pad = 0.06 } = {}) {
  const regionsByName = new Map();
  for (const p of atlasPages) for (const r of p.regions) regionsByName.set(r.name, { ...r, page: p.name });
  const off = new (S().Vector2)(), size = new (S().Vector2)();
  skeleton.getBounds(off, size, []);
  const k = Math.min((width * (1 - 2 * pad)) / size.x, (height * (1 - 2 * pad)) / size.y);
  const ox = (width - size.x * k) / 2, oy = (height - size.y * k) / 2;
  const toPx = (x, y) => [ox + (x - off.x) * k, oy + (off.y + size.y - y) * k];

  const parts = partsInPose(skeleton, regionsByName, toPx);
  const crops = new Map();
  const cropOf = (r) => { if (!crops.has(r.name)) crops.set(r.name, cropRegion(pages.get(r.page), r)); return crops.get(r.name); };

  const c = canvas(width, height), g = c.getContext('2d');
  if (background) { g.fillStyle = background; g.fillRect(0, 0, width, height); }
  const OPS = ['source-over', 'lighter', 'multiply', 'screen']; // Spine blend modes: normal, additive, multiply, screen
  for (const p of parts) { g.globalAlpha = p.alpha; g.globalCompositeOperation = OPS[p.blend] || 'source-over'; drawThroughTriangles(g, cropOf(p.region), p.tris); }
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  return { canvas: c, parts, crops: cropOf };
}

/**
 * Cut `painted` (same size as the render) back into the parts that are visible in front, in crop space.
 * Returns Map(regionName → { region, crop, layers: [{ layer, coverage }] }) for parts with any visible pixels.
 */
export function reproject(render, painted) {
  const { canvas: base, parts, crops } = render;
  const W = base.width, H = base.height;
  const covered = canvas(W, H), cg = covered.getContext('2d');
  const sil = canvas(W, H), sg = sil.getContext('2d');
  const out = new Map();
  for (let i = parts.length - 1; i >= 0; i--) { // front to back
    const p = parts[i];
    if (p.blend !== 0) continue; // glows and shading overlays keep their own art and don't hide what's behind
    const crop = crops(p.region);
    // Silhouette of this part, minus everything drawn in front of it.
    sg.clearRect(0, 0, W, H);
    drawThroughTriangles(sg, crop, p.tris);
    const vis = canvas(W, H), vg = vis.getContext('2d');
    vg.drawImage(painted, 0, 0, W, H);
    vg.globalCompositeOperation = 'destination-in'; vg.drawImage(sil, 0, 0);
    vg.globalCompositeOperation = 'destination-out'; vg.drawImage(covered, 0, 0);
    cg.drawImage(sil, 0, 0);
    // Back into crop space, kept inside the part's own silhouette.
    const layer = canvas(crop.width, crop.height), lg = layer.getContext('2d');
    drawThroughTriangles(lg, vis, p.tris, false);
    lg.globalCompositeOperation = 'destination-in'; lg.drawImage(crop, 0, 0);
    const a = lg.getImageData(0, 0, crop.width, crop.height).data;
    let coverage = 0; for (let j = 3; j < a.length; j += 4) coverage += a[j];
    if (!coverage) continue;
    const entry = out.get(p.region.name) ?? { region: p.region, crop, layers: [] };
    entry.layers.push({ layer, coverage });
    out.set(p.region.name, entry);
  }
  return out;
}

// Merge repaints from several poses: every pose's pixels are used, the pose that showed more of a part wins overlaps.
export function mergeRepaints(list) {
  const out = new Map();
  for (const m of list) for (const [k, v] of m) {
    const e = out.get(k) ?? { region: v.region, crop: v.crop, layers: [] };
    e.layers.push(...v.layers);
    out.set(k, e);
  }
  return out;
}

// Final part image: original crop with the painted layers on top (best-covered layer last).
export function partCanvas({ crop, layers }) {
  const c = canvas(crop.width, crop.height), g = c.getContext('2d');
  g.drawImage(crop, 0, 0);
  for (const { layer } of [...layers].sort((x, y) => x.coverage - y.coverage)) g.drawImage(layer, 0, 0);
  return c;
}

// New page images with every repainted part composed in. Returns Map(pageName → canvas).
export function composePages(pages, repainted) {
  const byPage = new Map();
  for (const entry of repainted.values()) {
    const { region } = entry;
    const cur = byPage.get(region.page) ?? pages.get(region.page);
    byPage.set(region.page, composePage(cur, region, partCanvas(entry)));
  }
  return byPage;
}

// Pose a fresh skeleton from `data` at `time` of `animation` (or the setup pose).
export function posedSkeleton(data, animation, time) {
  const sk = new (S().Skeleton)(data);
  sk.setToSetupPose();
  const anim = animation && data.findAnimation(animation);
  if (anim) anim.apply(sk, 0, Math.min(time ?? 0, anim.duration), false, null, 1, S().MixBlend.setup, S().MixDirection.mixIn);
  sk.updateWorldTransform(S().Physics ? S().Physics.update : undefined);
  return sk;
}
