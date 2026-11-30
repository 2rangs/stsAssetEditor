// Parts map: atlas pages with every region outlined and named; the regions the selected animation
// actually shows are highlighted. Hovering a region reports it so the editor can outline it on the character.
import { h } from '../app.js';
import { parseAtlasRegions, usedRegions } from './partsmap-core.js';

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
export function createPartsMap({ sides, animations, onHover, onPickAnimation }) {
  const el = h('div', { class: 'partsmap' });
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
        overlay.append(g);
      }
      const label = h('span', { class: 'hover-name', 'aria-live': 'polite' });
      // Cap each page at 360px tall; wide pages take the whole row, tall ones stay narrow.
      return h('figure', { class: 'page', style: `width:min(100%, ${Math.round((360 * p.width) / p.height)}px)` },
        h('figcaption', {}, h('strong', {}, p.name), h('span', { class: n ? 'okc' : 'muted' }, ` ${n}/${p.regions.length}개 사용`), label),
        h('div', { class: 'canvas', style: `aspect-ratio:${p.width}/${p.height}` },
          h('img', { src: cfg.pageUrl(p.name), alt: `${p.name} 텍스처`, loading: 'lazy' }), overlay));
    });

    el.replaceChildren(
      h('div', { class: 'filters' }, tabs, h('span', { class: 'muted' }, `${anim ? `"${anim}"` : '기본 자세'}에서 조각 ${usedCount}/${total}개 사용`)),
      chips,
      h('p', { class: 'muted' }, '금색은 이 동작에 나오는 조각, 회색은 다른 동작에서만 쓰는 조각이에요. 조각에 마우스를 올리면 위 캐릭터에서 그 부위가 표시돼요.'),
      h('div', { class: 'pages' }, pageEls));
  }

  function setAnimation(name) { anim = name; render(); }
  function setSides(next) { Object.assign(sides, next); for (const k of Object.keys(next)) delete cache[k]; render(); }

  return { el, render, setAnimation, setSides };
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
