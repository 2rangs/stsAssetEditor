// Parts map: atlas pages with every region outlined and named; the regions the selected animation
// actually shows are highlighted. Hovering a region reports it so the editor can outline it on the character.
import { h } from '../app.js';
import { parseAtlasRegions, usedRegions, fitRect } from './partsmap-core.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/**
 * sides: { orig: { label, atlasUrl, pageUrl(name), player() }, repl?: {...} }
 * onHover(side, regionName | null), onPickAnimation(name)
 */
export function createPartsMap({ sides, animations, onHover, onPickAnimation, onApplyPage }) {
  const el = h('div', { class: 'partsmap' });
  const editorBox = h('div', { class: 'part-editor', hidden: true });
  let version = 0; // bumps after an edit so page images reload
  const cache = {}; // side -> parsed pages
  let side = 'orig';
  let anim = null;

  async function pagesOf(s) {
    if (!cache[s]) cache[s] = parseAtlasRegions(await (await fetch(sides[s].atlasUrl)).text());
    return cache[s];
  }

  async function render() {
    const cfg = sides[side];
    if (!cfg) { side = 'orig'; return render(); }
    const pages = await pagesOf(side);
    const player = cfg.player();
    const used = player ? usedRegions(window.spine, player.skeleton.data, anim && player.skeleton.data.findAnimation(anim) ? anim : null) : new Set();
    const total = pages.reduce((n, p) => n + p.regions.length, 0);
    const usedCount = pages.reduce((n, p) => n + p.regions.filter((r) => used.has(r.name)).length, 0);

    const tabs = h('div', { class: 'seg', role: 'group', 'aria-label': '어느 쪽 텍스처' },
      Object.entries(sides).filter(([, v]) => v).map(([k, v]) => h('button', { 'aria-pressed': String(k === side), onclick: () => { side = k; render(); } }, v.label)));
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': '동작' },
      h('button', { class: 'chip', 'aria-pressed': String(!anim), onclick: () => setAnimation(null) }, '기본 자세'),
      animations().map((n) => h('button', { class: 'chip', 'aria-pressed': String(n === anim), onclick: () => { setAnimation(n); onPickAnimation?.(n); } }, n)));

    const pageEls = pages.map((p) => {
      const n = p.regions.filter((r) => used.has(r.name)).length;
      const overlay = svg('svg', { viewBox: `0 0 ${p.width} ${p.height}`, preserveAspectRatio: 'none', class: 'regions' });
      for (const r of p.regions) {
        const on = used.has(r.name);
        const g = svg('g', { class: on ? 'r used' : 'r' });
        const title = svg('title'); title.textContent = `${r.name}${r.rotate ? ` (회전 ${r.rotate}°)` : ''}${on ? '' : ' — 이 동작에선 안 쓰임'}`;
        g.append(title, svg('rect', { x: r.x, y: r.y, width: r.pageW, height: r.pageH }));
        g.addEventListener('mouseenter', () => { g.classList.add('hot'); label.textContent = r.name; onHover?.(side, r.name); });
        g.addEventListener('mouseleave', () => { g.classList.remove('hot'); label.textContent = ''; onHover?.(side, null); });
        if (onApplyPage) g.addEventListener('click', () => openEditor(side, p, r));
        overlay.append(g);
      }
      const label = h('span', { class: 'hover-name', 'aria-live': 'polite' });
      // Cap each page at 360px tall; wide pages take the whole row, tall ones stay narrow.
      return h('figure', { class: 'page', style: `width:min(100%, ${Math.round((360 * p.width) / p.height)}px)` },
        h('figcaption', {}, h('strong', {}, p.name), h('span', { class: n ? 'okc' : 'muted' }, ` ${n}/${p.regions.length}개 사용`), label),
        h('div', { class: 'canvas', style: `aspect-ratio:${p.width}/${p.height}` },
          h('img', { src: `${cfg.pageUrl(p.name)}?v=${version}`, alt: `${p.name} 텍스처`, loading: 'lazy' }), overlay));
    });

    el.replaceChildren(
      h('div', { class: 'filters' }, tabs, h('span', { class: 'muted' }, `${anim ? `"${anim}"` : '기본 자세'}에서 조각 ${usedCount}/${total}개 사용`)),
      chips,
      h('p', { class: 'muted' }, '금색은 이 동작에 나오는 조각, 회색은 다른 동작에서만 쓰는 조각이에요. 조각에 마우스를 올리면 위 캐릭터에서 그 부위가 표시되고, 클릭하면 그 조각을 내 그림으로 바꿀 수 있어요.'),
      editorBox,
      h('div', { class: 'pages' }, pageEls));
  }

  // ---- part editor
  async function openEditor(s, page, region) {
    // A replacement built from the original has the same pages: edit it, so earlier part edits are kept.
    if (s === 'orig' && sides.repl?.basedOnOriginal) {
      const rp = (await pagesOf('repl')).find((p) => p.name === page.name);
      const rr = rp?.regions.find((r) => r.name === region.name);
      if (rp && rr) { s = 'repl'; page = rp; region = rr; }
    }
    const cfg = sides[s];
    const pageImg = await loadImage(`${cfg.pageUrl(page.name)}?v=${version}`);
    const original = cropRegion(pageImg, region);
    let newImg = null, mode = 'contain';
    // Quick edits that work on the new picture, or on the current part when no picture is given.
    const adj = { hue: 0, sat: 100, bri: 100, flip: false };
    const edited = () => adj.hue !== 0 || adj.sat !== 100 || adj.bri !== 100 || adj.flip;
    const adjust = (src) => {
      if (!edited()) return src;
      const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
      const g = c.getContext('2d');
      g.filter = `hue-rotate(${adj.hue}deg) saturate(${adj.sat}%) brightness(${adj.bri}%)`;
      if (adj.flip) { g.translate(c.width, 0); g.scale(-1, 1); }
      g.drawImage(src, 0, 0);
      return c;
    };
    const finalPart = () => adjust(newImg ? fittedPart(newImg, region, mode, fitRect) : copyCanvas(original));
    const preview = h('div', { class: 'part-preview' });
    const showPreview = () => {
      // A DOM node can live in one place only: the "before" canvas stays put, the preview gets a copy.
      const c = finalPart();
      c.className = 'part-canvas';
      preview.replaceChildren(c);
      applyBtn.disabled = !newImg && !edited();
    };
    const slider = (label, key, min, max, unit) => {
      const out = h('output', {}, `${adj[key]}${unit}`);
      const input = h('input', { type: 'range', min, max, step: 1, value: adj[key], 'aria-label': label });
      input.addEventListener('input', () => { adj[key] = Number(input.value); out.textContent = `${adj[key]}${unit}`; showPreview(); });
      return h('label', { class: 'adj' }, `${label} `, input, ' ', out);
    };
    const edits = h('div', { class: 'adjust' },
      slider('색조', 'hue', -180, 180, '°'), slider('채도', 'sat', 0, 200, '%'), slider('밝기', 'bri', 0, 200, '%'),
      h('label', { class: 'adj' }, h('input', { type: 'checkbox', onchange: (e) => { adj.flip = e.target.checked; showPreview(); } }), ' 좌우 뒤집기'));
    const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: () => take(file.files[0]) });
    async function take(f) {
      if (!f) return;
      const url = URL.createObjectURL(f);
      try { newImg = await loadImage(url); } finally { URL.revokeObjectURL(url); }
      showPreview();
    }
    const drop = h('div', { class: 'drop small' }, h('span', {}, '새 그림을 여기에 놓거나'), h('button', { onclick: () => file.click() }, '그림 고르기'), file);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); take(e.dataTransfer.files[0]); });
    const modes = h('div', { class: 'seg', role: 'group', 'aria-label': '맞춤 방식' },
      [['contain', '비율 유지'], ['cover', '꽉 채우기(잘림)'], ['stretch', '늘이기']].map(([k, label]) =>
        h('button', { 'aria-pressed': String(k === mode), onclick: (e) => { mode = k; for (const b of e.target.parentElement.children) b.setAttribute('aria-pressed', String(b === e.target)); showPreview(); } }, label)));
    const busy = (on) => { applyBtn.disabled = on || !newImg; revertBtn && (revertBtn.disabled = on); };
    const applyBtn = h('button', { class: 'primary', onclick: async () => {
      busy(true);
      try {
        const composed = composePage(pageImg, region, finalPart());
        await onApplyPage(s, page.name, canvasToBase64Png(composed), { region: region.name });
        version++; close();
      } catch (e) { alert(e.message); busy(false); }
    } }, '이 조각에 적용');
    // Put the original part back (only on the replacement side, from the game's own texture).
    const origRegion = s === 'repl' && sides.orig ? (await pagesOf('orig')).flatMap((p) => p.regions.map((r) => ({ p, r }))).find((x) => x.r.name === region.name) : null;
    const revertBtn = origRegion ? h('button', { onclick: async () => {
      busy(true);
      try {
        const origPage = await loadImage(sides.orig.pageUrl(origRegion.p.name));
        const composed = composePage(pageImg, region, cropRegion(origPage, origRegion.r));
        await onApplyPage(s, page.name, canvasToBase64Png(composed), { region: region.name, revert: true });
        version++; close();
      } catch (e) { alert(e.message); busy(false); }
    } }, '원래 조각으로 되돌리기') : null;
    const close = () => { editorBox.hidden = true; editorBox.replaceChildren(); render(); };
    original.className = 'part-canvas';
    editorBox.replaceChildren(
      h('div', { class: 'part-head' }, h('strong', {}, `조각 바꾸기: ${region.name}`), h('span', { class: 'muted' }, ` ${page.name} · ${region.w}×${region.h}px${region.rotate ? ` · 텍스처에 ${region.rotate}° 돌아가 저장됨(자동 처리)` : ''}`),
        h('button', { class: 'link', onclick: close, 'aria-label': '닫기' }, ' 닫기')),
      h('div', { class: 'part-body' },
        h('figure', {}, h('figcaption', {}, '지금 조각'), original),
        h('figure', {}, h('figcaption', {}, '바뀔 모습'), preview),
        h('div', { class: 'part-actions' }, drop, modes, edits, h('p', {}, applyBtn, ' ', revertBtn))));
    showPreview();
    editorBox.hidden = false;
    editorBox.scrollIntoView({ block: 'nearest' });
  }

  function setAnimation(name) { anim = name; render(); }
  function setSides(next) {
    Object.assign(sides, next);
    for (const k of Object.keys(next)) delete cache[k];
    if (next.repl !== undefined) version++;
    render();
  }
  function showSide(k) { side = k; render(); }

  return { el, render, setAnimation, setSides, showSide };
}

// Screen-space outline of every attachment showing `regionName` on the player's current pose.
export function regionOutlines(player, regionName, toScreen) {
  const S = window.spine, out = [];
  const verts = [];
  for (const slot of player.skeleton.drawOrder) {
    const a = slot.getAttachment();
    if (!a || a.region?.name !== regionName) continue;
    let pts;
    if (a instanceof S.RegionAttachment) {
      verts.length = 8;
      a.computeWorldVertices(slot, verts, 0, 2);
      pts = [0, 2, 4, 6].map((i) => toScreen(verts[i], verts[i + 1]));
    } else if (a instanceof S.MeshAttachment) {
      verts.length = a.worldVerticesLength;
      a.computeWorldVertices(slot, 0, a.worldVerticesLength, verts, 0, 2);
      const hull = a.hullLength || a.worldVerticesLength;
      pts = [];
      for (let i = 0; i < hull; i += 2) pts.push(toScreen(verts[i], verts[i + 1]));
    }
    if (pts) out.push(pts);
  }
  return out;
}

// ---------------------------------------------------------------- part editing (canvas)
// A region packed with rotate:90 holds the upright image turned 90° counter-clockwise (Spine
// RegionAttachment.updateRegion maps the image's top edge to the footprint's left edge), so
// cropping turns it clockwise by `rotate` degrees and composing turns the new image back.

const rad = (deg) => (deg * Math.PI) / 180;

export async function loadImage(src) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

// Upright copy of one region from its page image.
export function cropRegion(pageImg, r) {
  const c = document.createElement('canvas');
  c.width = r.w; c.height = r.h;
  const g = c.getContext('2d');
  g.translate(r.w / 2, r.h / 2);
  g.rotate(rad(r.rotate));
  g.drawImage(pageImg, -(r.x + r.pageW / 2), -(r.y + r.pageH / 2));
  return c;
}

// Upright preview of `img` fitted into the part box.
export function fittedPart(img, r, mode, fitRect) {
  const c = document.createElement('canvas');
  c.width = r.w; c.height = r.h;
  const g = c.getContext('2d');
  const { dw, dh } = fitRect(r.w, r.h, img.naturalWidth || img.width, img.naturalHeight || img.height, mode);
  g.drawImage(img, (r.w - dw) / 2, (r.h - dh) / 2, dw, dh);
  return c;
}

// Page image with region `r` replaced by the upright canvas `part` (same size as the part box).
export function composePage(pageImg, r, part) {
  const c = document.createElement('canvas');
  c.width = pageImg.naturalWidth || pageImg.width; c.height = pageImg.naturalHeight || pageImg.height;
  const g = c.getContext('2d');
  g.drawImage(pageImg, 0, 0);
  g.save();
  g.beginPath(); g.rect(r.x, r.y, r.pageW, r.pageH); g.clip();
  g.clearRect(r.x, r.y, r.pageW, r.pageH);
  g.translate(r.x + r.pageW / 2, r.y + r.pageH / 2);
  g.rotate(-rad(r.rotate));
  g.drawImage(part, -r.w / 2, -r.h / 2, r.w, r.h);
  g.restore();
  return c;
}

export const canvasToBase64Png = (c) => c.toDataURL('image/png').split(',')[1];

function copyCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  return c;
}
