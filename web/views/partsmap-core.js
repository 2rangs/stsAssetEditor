// Pure helpers for the parts map (run in the browser and in node tests).

const num = (v) => v.split(',').map((x) => Number(x.trim()));
const rot = (v) => (v === 'true' ? 90 : v === 'false' ? 0 : Number(v) || 0);

// Spine atlas text → [{ name, width, height, regions: [{ name, x, y, w, h, rotate, pageW, pageH }] }].
// w/h are the region's own (unrotated) size; pageW/pageH the rectangle it occupies on the page.
// Supports the 4.x format (bounds:) and the legacy one (xy: / size:).
export function parseAtlasRegions(text) {
  const pages = [];
  let page = null, region = null, expectPage = true;
  const finish = () => {
    if (!region) return;
    const turned = region.rotate === 90 || region.rotate === 270;
    // offsets: where the trimmed image sits in the original (untrimmed) image, from the bottom-left.
    region.ox ??= 0; region.oy ??= 0; region.ow ??= region.w; region.oh ??= region.h;
    region.pageW = turned ? region.h : region.w;
    region.pageH = turned ? region.w : region.h;
    page.regions.push(region);
    region = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { finish(); expectPage = true; continue; }
    if (expectPage) { page = { name: line, width: 0, height: 0, regions: [] }; pages.push(page); expectPage = false; continue; }
    const colon = line.indexOf(':');
    if (colon < 0) { finish(); region = { name: line, x: 0, y: 0, w: 0, h: 0, rotate: 0 }; continue; }
    const key = line.slice(0, colon).trim(), val = line.slice(colon + 1).trim();
    if (!region) {
      if (key === 'size') [page.width, page.height] = num(val);
      continue;
    }
    if (key === 'bounds') [region.x, region.y, region.w, region.h] = num(val);
    else if (key === 'xy') [region.x, region.y] = num(val);
    else if (key === 'size') [region.w, region.h] = num(val);
    else if (key === 'rotate') region.rotate = rot(val);
    else if (key === 'offsets') [region.ox, region.oy, region.ow, region.oh] = num(val);
    else if (key === 'offset') [region.ox, region.oy] = num(val);
    else if (key === 'orig') [region.ow, region.oh] = num(val);
  }
  finish();
  return pages;
}

// Only textured attachments (region/mesh) have an atlas region; paths, boxes and clips do not.
export const regionNameOf = (a) => a?.region?.name ?? null;

// Names of the atlas regions visible at any point of `animName` (or the setup pose when null).
export function usedRegions(S, data, animName, steps = 30) {
  const sk = new S.Skeleton(data);
  const anim = animName ? data.findAnimation(animName) : null;
  const used = new Set();
  const n = anim ? steps : 0;
  for (let i = 0; i <= n; i++) {
    sk.setToSetupPose();
    if (anim) anim.apply(sk, 0, (anim.duration * i) / steps, false, null, 1, S.MixBlend.setup, S.MixDirection.mixIn);
    for (const slot of sk.drawOrder) {
      const a = slot.getAttachment();
      if (!a || slot.color.a <= 0) continue;
      if (a.sequence) for (const r of a.sequence.regions) { if (r?.name) used.add(r.name); }
      else { const name = regionNameOf(a); if (name) used.add(name); }
    }
  }
  return used;
}

// Size to draw an image of imgW × imgH inside a part box of boxW × boxH.
// contain: whole image visible, aspect kept · cover: box filled, aspect kept (overflow clipped) · stretch: box filled exactly.
export function fitRect(boxW, boxH, imgW, imgH, mode = 'contain') {
  if (mode === 'stretch') return { dw: boxW, dh: boxH };
  const s = mode === 'cover' ? Math.max(boxW / imgW, boxH / imgH) : Math.min(boxW / imgW, boxH / imgH);
  return { dw: imgW * s, dh: imgH * s };
}
