// Layered PSD (e.g. See-through output) → layers, masks, packed atlas pages, and a composite picture.
import { h } from '../app.js';

// Visible pixel layers in drawing order (bottom first), groups flattened.
export async function readPsdLayers(file) {
  if (!window.agPsd) throw new Error('PSD 읽기 라이브러리가 없습니다 (npm run vendor)');
  const psd = window.agPsd.readPsd(await file.arrayBuffer(), { skipThumbnail: true });
  const out = [];
  const walk = (nodes, hiddenParent) => {
    for (const n of nodes || []) {
      const hidden = hiddenParent || n.hidden;
      if (n.children) { walk(n.children, hidden); continue; }
      if (hidden || !n.canvas || !n.canvas.width || !n.canvas.height) continue;
      out.push({ name: n.name || `layer${out.length}`, canvas: n.canvas, opacity: n.opacity ?? 1, rect: { x: n.left ?? 0, y: n.top ?? 0, w: n.canvas.width, h: n.canvas.height } });
    }
  };
  walk(psd.children, false);
  if (!out.length) throw new Error('PSD에 보이는 레이어가 없습니다');
  return { width: psd.width, height: psd.height, layers: out };
}

// Grid cells (cell × cell px) of a layer that contain visible pixels. Cell size is shared by all layers.
export function layerMask(canvas, cell) {
  const W = canvas.width, H = canvas.height;
  const cols = Math.max(1, Math.ceil(W / cell)), rows = Math.max(1, Math.ceil(H / cell));
  const cw = W / cols, ch = H / rows;
  const a = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const cells = new Array(cols * rows).fill(0);
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) if (a[(y * W + x) * 4 + 3] > 16) cells[Math.min(rows - 1, Math.floor(y / ch)) * cols + Math.min(cols - 1, Math.floor(x / cw))] = 1;
  return { cols, rows, cells };
}

// Shelf-pack layers into pages of at most `max` px (2 px gaps). Returns pages (canvases) and each layer's spot.
export function packLayers(layers, max = 2048) {
  const order = layers.map((l, i) => i).sort((a, b) => layers[b].rect.h - layers[a].rect.h);
  const pages = [];
  const spots = new Array(layers.length);
  let page = null, x = 0, y = 0, shelf = 0;
  const newPage = () => { page = { w: 0, h: 0, items: [] }; pages.push(page); x = 2; y = 2; shelf = 0; };
  newPage();
  for (const i of order) {
    const { w, h: hh } = layers[i].rect;
    if (w + 4 > max || hh + 4 > max) throw new Error(`레이어 "${layers[i].name}"가 너무 큽니다 (${w}×${hh})`);
    if (x + w + 2 > max) { x = 2; y += shelf + 2; shelf = 0; }
    if (y + hh + 2 > max) newPage();
    spots[i] = { page: pages.length - 1, x, y };
    page.items.push(i);
    page.w = Math.max(page.w, x + w + 2); page.h = Math.max(page.h, y + hh + 2);
    x += w + 2; shelf = Math.max(shelf, hh);
  }
  const canvases = pages.map((pg, pi) => {
    const c = document.createElement('canvas'); c.width = pg.w; c.height = pg.h;
    const g = c.getContext('2d');
    for (const i of pg.items) g.drawImage(layers[i].canvas, spots[i].x, spots[i].y);
    return { name: `layers${pi ? `_${pi + 1}` : ''}.png`, canvas: c };
  });
  return { pages: canvases, spots: spots.map((s) => ({ page: canvases[s.page].name, x: s.x, y: s.y })) };
}

export function compositeLayers(width, height, layers) {
  const c = document.createElement('canvas'); c.width = width; c.height = height;
  const g = c.getContext('2d');
  for (const l of layers) { g.globalAlpha = l.opacity; g.drawImage(l.canvas, l.rect.x, l.rect.y); }
  return c;
}

export const PART_GROUPS = {
  auto: { label: '이름으로 자동', bones: null },
  head: { label: '머리', bones: ['head'] },
  body: { label: '몸통', bones: ['hips', 'spine'] },
  top: { label: '상의(어깨까지)', bones: ['hips', 'spine', 'upper_arm_l', 'upper_arm_r'] },
  arm_l: { label: '왼팔', bones: ['upper_arm_l', 'forearm_l', 'hand_l'] },
  arm_r: { label: '오른팔', bones: ['upper_arm_r', 'forearm_r', 'hand_r'] },
  leg_l: { label: '왼다리', bones: ['hips', 'thigh_l', 'shin_l', 'foot_l'] },
  leg_r: { label: '오른다리', bones: ['hips', 'thigh_r', 'shin_r', 'foot_r'] },
  legs: { label: '양다리', bones: ['hips', 'thigh_l', 'shin_l', 'foot_l', 'thigh_r', 'shin_r', 'foot_r'] },
  weapon: { label: '무기', bones: ['weapon', 'hand_l', 'hand_r'] },
  near: { label: '가까운 뼈(위치)', bones: [] },
};

// Table to check/override which body part each layer follows. Returns { el, groups: () => bones per layer }.
export function layerTable(layers) {
  const sels = layers.map(() => h('select', { 'aria-label': '붙일 부위' }, Object.entries(PART_GROUPS).map(([k, v]) => h('option', { value: k }, v.label))));
  const rows = layers.slice().reverse().map((l) => {
    const i = layers.indexOf(l);
    const thumb = document.createElement('canvas');
    const s = Math.min(1, 48 / Math.max(l.rect.w, l.rect.h)); thumb.width = Math.max(1, l.rect.w * s); thumb.height = Math.max(1, l.rect.h * s);
    thumb.getContext('2d').drawImage(l.canvas, 0, 0, thumb.width, thumb.height);
    thumb.className = 'layer-thumb';
    return h('tr', {}, h('td', {}, thumb), h('th', { scope: 'row' }, l.name), h('td', {}, sels[i]));
  });
  return {
    el: h('table', { class: 'match layers' }, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, '레이어 (위가 앞)'), h('th', {}, '붙일 부위'))), h('tbody', {}, rows)),
    groups: () => sels.map((s) => PART_GROUPS[s.value].bones),
  };
}
