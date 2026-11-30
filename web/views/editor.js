import { api, h, toast, state, onLeave, createProjectFlow, renderProjectPicker } from '../app.js';
import { assetUrl, displayName, CATEGORY_LABEL } from './browser.js';
import { compare, summarize, suggestMapping } from './validate.js';
import { createPartsMap, regionOutlines } from './partsmap.js';
import { createRepaintPanel } from './aipanel.js';
import { jointEditor, coverageMask, createTalkPanel } from './puppet.js';
import { readPsdLayers, layerMask, packLayers, compositeLayers, layerTable } from './layers.js';

const IDLE_CANDIDATES = ['idle_loop', 'idle', 'Idle'];
const basename = (p) => p.split('/').pop();

// Wrap spine.SpinePlayer in a promise. Resolves with the player once the skeleton is loaded.
function mountPlayer(el, { skel, atlas, animation }) {
  return new Promise((resolve, reject) => {
    const player = new spine.SpinePlayer(el, {
      skeleton: skel,
      atlas,
      animation,
      showControls: false,
      premultipliedAlpha: false,
      alpha: true,
      backgroundColor: '#00000000',
      showLoading: true,
      success: (p) => resolve(p),
      error: (p, msg) => reject(new Error(msg)),
    });
    player.__el = el;
  });
}

function setupBounds(player) {
  const s = player.skeleton;
  s.setToSetupPose();
  s.updateWorldTransform(spine.Physics ? spine.Physics.update : undefined);
  const off = new spine.Vector2(), size = new spine.Vector2();
  s.getBounds(off, size, []);
  return { x: off.x, y: off.y, width: size.x, height: size.y };
}

// Area an animation covers over its whole duration (sampled), so big moves like attacks are not cut off.
function animationBounds(player, name) {
  const data = player.skeleton.data;
  const anim = name && data.findAnimation(name);
  const sk = new spine.Skeleton(data);
  const off = new spine.Vector2(), size = new spine.Vector2();
  let box = null;
  const steps = anim ? 16 : 0;
  for (let i = 0; i <= steps; i++) {
    sk.setToSetupPose();
    if (anim) anim.apply(sk, 0, (anim.duration * i) / steps, false, null, 1, spine.MixBlend.setup, spine.MixDirection.mixIn);
    sk.updateWorldTransform(spine.Physics ? spine.Physics.update : undefined);
    sk.getBounds(off, size, []);
    if (!isFinite(size.x) || !isFinite(size.y)) continue;
    box = unionBounds(box, { x: off.x, y: off.y, width: size.x, height: size.y });
  }
  return box || setupBounds(player);
}

function unionBounds(a, b) {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}

// Same camera for both players so sizes are comparable, big enough for both whole animations.
function applyViewport(player, b) {
  player.config.viewport = {
    x: b.x - b.width * 0.08, y: b.y - b.height * 0.12, width: b.width * 1.16, height: b.height * 1.2,
    padLeft: 0, padRight: 0, padTop: 0, padBottom: 0, transitionTime: 0, animations: {},
  };
}

function firstAnimation(names) {
  return IDLE_CANDIDATES.find((n) => names.includes(n)) || names[0];
}

async function filesToPayload(fileList) {
  const files = [];
  for (const f of fileList) {
    const bytes = new Uint8Array(await f.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    files.push({ name: f.name, b64: btoa(bin) });
  }
  return files;
}

export async function renderEditor(view, assetId) {
  const catalog = await state.loadCatalog();
  const asset = catalog.find((a) => a.id === assetId);
  if (!asset) throw new Error(`에셋을 찾을 수 없습니다: ${assetId}`);
  const refs = await api('GET', `${assetUrl(asset.id)}/refs`);
  const base = `${assetUrl(asset.id)}/orig/`;

  const players = { orig: null, repl: null };
  window.__studioPlayers = players; // for debugging in devtools
  const summaries = { orig: null, repl: null };
  let bounds = null;
  let current = null;
  let playing = true;

  const origEl = h('div', { class: 'player' });
  const replEl = h('div', { class: 'player' });
  const origMissing = h('div', { class: 'missing', hidden: true });
  const replMissing = h('div', { class: 'missing', hidden: true });
  const replSide = h('div', { class: 'side' });
  const animSel = h('select', { 'aria-label': '애니메이션', disabled: true });
  const playBtn = h('button', { disabled: true, onclick: () => {
    playing = !playing;
    for (const p of Object.values(players)) if (p) (playing ? p.play() : p.pause());
    playBtn.textContent = playing ? '일시정지' : '재생';
  } }, '일시정지');
  const checks = h('ul', { class: 'checks', 'aria-live': 'polite' });
  const matchBox = h('div', { class: 'matching' });
  const repUrl = () => `/api/projects/${state.project.id}/replacements/${encodeURIComponent(asset.id)}`;


  function setAnimation(name) {
    current = name;
    partsMap.setAnimation(name);
    let box = null;
    for (const [k, p] of Object.entries(players)) if (p) box = unionBounds(box, animationBounds(p, summaries[k].animations.includes(name) ? name : null));
    if (box) for (const p of Object.values(players)) if (p) applyViewport(p, box);
    for (const [k, p] of Object.entries(players)) {
      if (!p) continue;
      const has = summaries[k].animations.includes(name);
      (k === 'orig' ? origMissing : replMissing).hidden = has;
      (k === 'orig' ? origMissing : replMissing).textContent = has ? ''
        : k === 'repl' ? `"${name}"에 짝지은 동작이 없어요. 아래 '동작 매칭'에서 고르세요` : `원본에 "${name}" 동작이 없어요`;
      if (has) { p.setAnimation(name, true); if (playing) p.play(); else p.pause(); }
    }
  }

  function refreshAnimations() {
    // The game only plays its own animation names, so those are what we preview.
    const names = summaries.orig?.animations?.length ? summaries.orig.animations : (summaries.repl?.animations || []);
    animSel.replaceChildren(...names.map((n) => h('option', { value: n, selected: n === current }, n)));
    animSel.disabled = !names.length;
    playBtn.disabled = !names.length;
  }
  animSel.addEventListener('change', () => setAnimation(animSel.value));

  function renderChecks(uploadErrors) {
    const items = [];
    if (uploadErrors?.length) uploadErrors.forEach((e) => items.push(h('li', { class: 'error' }, e)));
    if (summaries.orig && summaries.repl) {
      const r = compare(summaries.orig, summaries.repl, refs);
      r.errors.forEach((x) => items.push(h('li', { class: 'error' }, x.title, x.detail && h('span', { class: 'detail' }, x.detail))));
      r.warnings.forEach((x) => items.push(h('li', { class: 'warning' }, x.title, x.detail && h('span', { class: 'detail' }, x.detail))));
      r.passes.forEach((x) => items.push(h('li', { class: 'pass' }, x.title)));
      r.info.forEach((x) => items.push(h('li', { class: 'info' }, x.title, x.detail && h('span', { class: 'detail' }, x.detail))));
    } else if (!uploadErrors?.length) {
      items.push(h('li', { class: 'info' }, '교체본을 올리면 원본과 비교한 결과가 여기에 나옵니다.'));
    }
    checks.replaceChildren(...items);
  }

  async function loadOriginal() {
    const p = await mountPlayer(origEl, { skel: base + basename(asset.skelPath), atlas: base + basename(asset.atlasPath) });
    players.orig = p;
    summaries.orig = summarize(p.skeleton.data, (bounds = setupBounds(p)));
    current = firstAnimation(summaries.orig.animations);
    refreshAnimations();
    setAnimation(current);
  }

  function dropZone() {
    const input = h('input', { type: 'file', multiple: true, accept: '.skel,.json,.atlas,.png,.jpg,.jpeg,.webp,.psd', hidden: true, onchange: () => upload(input.files) });
    const zone = h('div', { class: 'drop' },
      h('strong', {}, 'Spine 파일을 여기에 놓으세요'),
      h('span', {}, '.skel 또는 .json 1개 + .atlas 1개 + atlas가 쓰는 .png 전부'),
      h('span', { class: 'muted' }, 'Spine 4.0·4.1 파일은 4.2로 자동 변환됩니다'),
      h('span', { class: 'muted' }, '완성된 그림(PNG·JPG)만 놓으면 그림으로 캐릭터를 만들어요'),
      h('span', { class: 'muted' }, '레이어가 나뉜 PSD(See-through 등)를 놓으면 부위별로 움직이는 캐릭터를 만들어요'),
      h('button', { onclick: () => input.click() }, '파일 고르기'),
      input);
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); upload(e.dataTransfer.files); });
    return zone;
  }

  async function upload(fileList) {
    if (!state.project) {
      toast('먼저 모드 프로젝트를 만들거나 고르세요', 'error');
      return createProjectFlow();
    }
    const list = [...fileList];
    const psd = list.find((f) => /\.psd$/i.test(f.name));
    if (psd) return psdFlow(psd);
    const isSpine = (f) => /\.(skel|json|atlas)$/i.test(f.name);
    if (list.length && !list.some(isSpine) && list.every((f) => f.type.startsWith('image/'))) return imagesFlow(list);
    try {
      const files = await filesToPayload(list);
      const r = await api('PUT', `/api/projects/${state.project.id}/replacements/${encodeURIComponent(asset.id)}`, { files });
      if (!r.ok) { renderChecks(r.errors); toast('교체본을 저장하지 못했습니다. 아래 오류를 확인하세요.', 'error'); return; }
      await state.loadProject();
      renderProjectPicker();
      toast(r.convertedFrom ? `Spine ${r.convertedFrom} 파일을 4.2로 변환해서 저장했습니다` : '교체본을 저장했습니다');
      await showReplacement();
    } catch (e) { toast(e.message, 'error'); }
  }

  const secs = (d) => `${d.toFixed(2)}초`;

  async function saveScale(scale) {
    try { await api('PUT', `${repUrl()}/scale`, { scale: Math.round(scale * 1000) / 1000 }); }
    catch (e) { toast(e.message, 'error'); }
    await state.loadProject();
    await showReplacement();
  }

  function scaleControls(rep) {
    const cur = rep.scale ?? 1;
    const out = h('output', {}, `×${cur.toFixed(2)}`);
    // Log slider: ×0.05 … ×20.
    const range = h('input', { type: 'range', min: -3, max: 3, step: 0.01, 'aria-label': '교체본 크기' });
    range.value = String(Math.log10(cur) * 2.3);
    range.addEventListener('input', () => { out.textContent = `×${(10 ** (range.value / 2.3)).toFixed(2)}`; });
    range.addEventListener('change', () => saveScale(10 ** (range.value / 2.3)));
    return h('div', { class: 'scale' },
      h('label', {}, '크기 ', range, ' ', out),
      h('button', { onclick: () => {
        const rawHeight = summaries.repl ? summaries.repl.height / cur : 0;
        if (rawHeight > 0 && summaries.orig) saveScale(summaries.orig.height / rawHeight);
      } }, '원본 키에 맞추기'));
  }

  async function saveMap(map) {
    await api('PUT', `${repUrl()}/animations`, { map });
    await state.loadProject();
    await showReplacement();
  }

  async function renderMatching(rep) {
    if (!rep || !summaries.orig) { matchBox.replaceChildren(); return; }
    const { animations: mine, map } = await api('GET', `${repUrl()}/animations`);
    const myNames = mine.map((a) => a.name);
    if (rep.animationMap === undefined) {
      // First time: fill in suggestions so the game gets the right names without any clicks.
      return saveMap(suggestMapping(summaries.orig.animations, myNames));
    }
    const game = await api('GET', `${assetUrl(asset.id)}/game`).catch(() => ({ animations: [] }));
    const info = Object.fromEntries(game.animations.map((a) => [a.name, a]));
    const fallback = map.idle_loop || Object.values(map)[0] || myNames[0];
    const rows = summaries.orig.animations.map((game) => {
      const sel = h('select', { 'aria-label': `${game}에 쓸 내 동작`, onchange: () => saveMap({ ...map, [game]: sel.value || null }) },
        h('option', { value: '' }, `— 기본 동작으로 대체${fallback ? ` (${fallback})` : ''} —`),
        mine.map((a) => h('option', { value: a.name, selected: map[game] === a.name }, `${a.name} (${secs(a.duration)})`)));
      const evCount = info[game]?.events?.length || 0;
      return h('tr', { class: map[game] ? '' : 'unmatched' },
        h('th', { scope: 'row' }, h('button', { class: 'link', title: '이 동작 미리보기', onclick: () => { animSel.value = game; setAnimation(game); } }, `▶ ${game}`),
          h('span', { class: 'muted' }, ` ${secs(info[game]?.duration || 0)}`),
          evCount ? h('span', { class: 'ev', title: info[game].events.map((e) => `${e.name} @ ${e.time.toFixed(2)}초`).join('\n') }, ` ⚡ 타격 신호 ${evCount}개 복사`) : null),
        h('td', {}, sel));
    });
    const unmatched = summaries.orig.animations.filter((g) => !map[g]).length;
    matchBox.replaceChildren(
      h('p', { class: unmatched ? 'warn' : 'okc' }, unmatched
        ? `게임 동작 ${unmatched}개는 짝이 없어서 기본 동작(${fallback})으로 대신 나와요. 맞는 동작이 있으면 골라 주세요.`
        : '게임 동작이 모두 짝지어졌어요.'),
      h('table', { class: 'match' }, h('thead', {}, h('tr', {}, h('th', {}, '게임 동작 (원본 길이)'), h('th', {}, '내 파일의 동작'))), h('tbody', {}, rows)),
      h('p', { class: 'muted' }, '⚡ 원본의 타격·효과음 신호는 같은 비율 지점에 자동으로 복사됩니다.'),
      h('p', {}, h('button', { onclick: () => saveMap(suggestMapping(summaries.orig.animations, myNames)) }, '자동 추천으로 다시 맞추기')));
  }

  // ---- Effect attach points (bones/slots the game's scenes look up by name)
  const effectList = [...refs.slots.map((name) => ({ kind: 'slots', name })), ...refs.bones.map((name) => ({ kind: 'bones', name }))];
  const COLORS = ['#ff5a5f', '#4cc9f0', '#f7b801', '#90be6d', '#c77dff', '#f9844a'];
  const colorOf = (i) => COLORS[i % COLORS.length];
  const effectBox = h('div', { class: 'effects' });
  const markerLayers = { orig: h('div', { class: 'markers' }), repl: h('div', { class: 'markers' }) };
  let picking = null; // effect being placed
  let hover = null; // { side, name } region hovered in the parts map

  const partsMap = createPartsMap({
    sides: { orig: { label: '원본', atlasUrl: base + basename(asset.atlasPath), pageUrl: (n) => base + encodeURIComponent(n), player: () => players.orig } },
    animations: () => summaries.orig?.animations || [],
    onHover: (side, name) => { hover = name ? { side, name } : null; },
    onPickAnimation: (n) => { animSel.value = n; setAnimation(n); },
    onApplyPage: applyPartPage,
  });

  // Copy the game's own skeleton, atlas and pages (as PNG) into a new replacement, so parts can be edited
  // without Spine. Pages are decoded by the browser, which reads WebP on every OS.
  async function createFromOriginal() {
    const toB64 = (buf) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
    const skelName = basename(asset.skelPath), atlasName = basename(asset.atlasPath);
    const files = [
      { name: skelName, b64: toB64(await (await fetch(base + skelName)).arrayBuffer()) },
      { name: atlasName, b64: toB64(await (await fetch(base + atlasName)).arrayBuffer()) },
    ];
    for (const pg of asset.pages.map(basename)) {
      const img = new Image(); img.src = base + encodeURIComponent(pg); await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      files.push({ name: pg, b64: c.toDataURL('image/png').split(',')[1] });
    }
    const r = await api('PUT', repUrl(), { files, basedOnOriginal: true });
    if (!r.ok) throw new Error(r.errors.join('\n'));
    await state.loadProject();
  }

  // Write several repainted pages into an original-based replacement (created from the game files if needed).
  async function applyRepaintedPages(pagesMap) {
    if (!state.project) { createProjectFlow(); throw new Error('먼저 모드 프로젝트를 만들거나 고르세요'); }
    const rep = state.project.replacements[asset.id];
    if (!rep?.basedOnOriginal) {
      if (rep && !confirm('지금 교체본을 지우고, 원본을 바탕으로 새 교체본을 만들어 다시 칠한 그림을 넣을까요?')) throw new Error('취소했습니다');
      await createFromOriginal();
    }
    for (const [name, c] of pagesMap) await api('PUT', `${repUrl()}/page`, { name, b64: c.toDataURL('image/png').split(',')[1] });
    await state.loadProject(); renderProjectPicker();
    await showReplacement();
    partsMap.showSide('repl');
  }

  const repaintPanel = createRepaintPanel({
    data: () => players.orig?.skeleton.data,
    base, atlasName: basename(asset.atlasPath),
    applyPages: applyRepaintedPages,
  });

  async function applyPartPage(side, pageName, b64) {
    if (!state.project) { createProjectFlow(); throw new Error('먼저 모드 프로젝트를 만들거나 고르세요'); }
    let rep = state.project.replacements[asset.id];
    if (side === 'orig' && !rep?.basedOnOriginal) {
      if (rep && !confirm('지금 교체본을 지우고, 원본을 바탕으로 새 교체본을 만들어 이 조각만 바꿀까요?')) throw new Error('취소했습니다');
      toast('원본을 바탕으로 교체본을 만드는 중…');
      await createFromOriginal();
    }
    await api('PUT', `${repUrl()}/page`, { name: pageName, b64 });
    await state.loadProject();
    renderProjectPicker();
    await showReplacement();
    partsMap.showSide('repl');
    toast(`${pageName}의 조각을 바꿨어요`);
  }

  function boneFor(player, e) {
    const sk = player?.skeleton;
    if (!sk) return null;
    return e.kind === 'slots' ? sk.findSlot(e.name)?.bone : sk.findBone(e.name);
  }

  function screenOf(player, x, y) {
    const c = player.canvas, v = new spine.Vector3(x, y, 0);
    player.sceneRenderer.camera.worldToScreen(v, c.clientWidth, c.clientHeight);
    return { left: v.x, top: c.clientHeight - v.y };
  }

  // Dots follow the bones every frame, so the user sees where effects will appear during each animation.
  let rafId = 0;
  function drawMarkers() {
    for (const k of ['orig', 'repl']) {
      const layer = markerLayers[k], p = players[k];
      const dots = [];
      if (p) effectList.forEach((e, i) => {
        const b = boneFor(p, e);
        if (!b) return;
        const { left, top } = screenOf(p, b.worldX, b.worldY);
        dots.push(h('span', { class: 'dot', style: `left:${left}px;top:${top}px;--c:${colorOf(i)}`, title: e.name }, h('em', {}, e.name)));
      });
      if (k === 'repl' && drawing?.screen.length > 1) {
        const NS = 'http://www.w3.org/2000/svg';
        const svgEl = document.createElementNS(NS, 'svg'); svgEl.setAttribute('class', 'outline path');
        const line = document.createElementNS(NS, 'polyline');
        line.setAttribute('points', drawing.screen.map(([x, y]) => `${x},${y}`).join(' '));
        svgEl.append(line); dots.push(svgEl);
      }
      if (p && hover?.side === k) {
        const shapes = regionOutlines(p, hover.name, (x, y) => screenOf(p, x, y));
        if (shapes.length) {
          const NS = 'http://www.w3.org/2000/svg';
          const svgEl = document.createElementNS(NS, 'svg');
          svgEl.setAttribute('class', 'outline');
          for (const pts of shapes) {
            const poly = document.createElementNS(NS, 'polygon');
            poly.setAttribute('points', pts.map((q) => `${q.left},${q.top}`).join(' '));
            svgEl.append(poly);
          }
          dots.push(svgEl);
        }
      }
      layer.replaceChildren(...dots);
    }
    rafId = requestAnimationFrame(drawMarkers);
  }
  rafId = requestAnimationFrame(drawMarkers);
  onLeave(() => { cancelAnimationFrame(rafId); for (const p of Object.values(players)) p?.dispose?.(); });

  async function saveEffects(effects) {
    try { await api('PUT', `${repUrl()}/effects`, { effects }); toast('이펙트 위치를 저장했습니다'); }
    catch (e) { toast(e.message, 'error'); }
    await state.loadProject();
    await showReplacement();
  }

  // Click on the replacement: attach to the nearest bone (by distance to the bone segment), keep the local offset.
  function pickAt(ev) {
    if (!picking || !players.repl) return;
    const p = players.repl, c = p.canvas, r = c.getBoundingClientRect();
    const w = p.sceneRenderer.camera.screenToWorld(new spine.Vector3(ev.clientX - r.left, ev.clientY - r.top, 0), c.clientWidth, c.clientHeight);
    const effectNames = new Set(effectList.map((e) => e.name));
    let best = null, bestD = Infinity;
    for (const b of p.skeleton.bones) {
      if (b.data.name.startsWith('fx_') || effectNames.has(b.data.name)) continue;
      const ex = b.worldX + b.a * b.data.length, ey = b.worldY + b.c * b.data.length;
      const dx = ex - b.worldX, dy = ey - b.worldY, len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, ((w.x - b.worldX) * dx + (w.y - b.worldY) * dy) / len2)) : 0;
      const d = Math.hypot(w.x - (b.worldX + t * dx), w.y - (b.worldY + t * dy));
      if (d < bestD) { bestD = d; best = b; }
    }
    if (!best) return;
    const local = best.worldToLocal(new spine.Vector2(w.x, w.y));
    const rep = state.project.replacements[asset.id];
    const scale = rep.scale ?? 1;
    const effects = { slots: { ...(rep.effects?.slots || {}) }, bones: { ...(rep.effects?.bones || {}) } };
    effects[picking.kind][picking.name] = { bone: best.data.name, x: local.x / scale, y: local.y / scale };
    stopPicking();
    saveEffects(effects);
  }

  function startPicking(e) {
    picking = e;
    replSide.classList.add('picking');
    for (const p of Object.values(players)) p?.pause();
    renderEffects();
  }
  function stopPicking() {
    picking = null;
    replSide.classList.remove('picking');
    for (const p of Object.values(players)) if (p && playing) p.play();
    renderEffects();
  }
  replSide.addEventListener('click', (ev) => { if (picking && ev.target.tagName === 'CANVAS') pickAt(ev); });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && picking) stopPicking(); });

  function renderEffects() {
    const rep = state.project?.replacements?.[asset.id];
    if (!effectList.length) { effectBox.replaceChildren(h('p', { class: 'muted' }, '이 에셋에는 게임이 이펙트를 붙이는 지점이 없어요.')); return; }
    const rows = effectList.map((e, i) => {
      const placed = rep?.effects?.[e.kind]?.[e.name];
      const inFile = !placed && players.repl && boneFor(players.repl, e);
      return h('tr', {},
        h('th', { scope: 'row' }, h('span', { class: 'swatch', style: `--c:${colorOf(i)}` }), ` ${e.name}`, h('span', { class: 'muted' }, e.kind === 'slots' ? ' 슬롯' : ' 뼈')),
        h('td', { class: placed || inFile ? 'okc' : 'warn' }, placed ? `✔ ${placed.bone} 뼈에 붙음` : inFile ? '✔ 파일에 이미 있음' : '아직 안 정함'),
        h('td', {}, rep ? [
          h('button', { class: picking?.name === e.name ? 'primary' : '', onclick: () => (picking?.name === e.name ? stopPicking() : startPicking(e)) },
            picking?.name === e.name ? '찍는 중… (취소)' : '교체본에서 찍기'),
          placed ? h('button', { class: 'link', onclick: () => {
            const effects = { slots: { ...(rep.effects?.slots || {}) }, bones: { ...(rep.effects?.bones || {}) } };
            delete effects[e.kind][e.name];
            saveEffects(effects);
          } }, ' 지우기') : null,
        ] : null));
    });
    effectBox.replaceChildren(...[
      h('p', { class: 'muted' }, '원본 위의 색 점이 게임에서 이펙트가 붙는 자리예요. 동작에 따라 나타나는 점도 있어요(예: 베기 궤적은 공격 중에만). "교체본에서 찍기"를 누르고 교체본에서 같은 자리를 클릭하세요.'),
      picking ? h('p', { class: 'warn' }, `교체본에서 "${picking.name}"를 붙일 곳을 클릭하세요. (Esc로 취소)`) : null,
      h('table', { class: 'match' }, h('tbody', {}, rows)),
    ].filter(Boolean));
  }

  // ---- Draw a motion path (e.g. a downward slam) for the selected animation on the replacement
  let drawing = null; // { anim, pts: [[x, y] world], screen: [[left, top]] }
  const drawHint = h('div', { class: 'draw-hint', hidden: true });

  function startDrawing() {
    if (!players.repl) return;
    const anim = animSel.value;
    drawing = { anim, pts: [], screen: [] };
    replSide.classList.add('drawing');
    for (const p of Object.values(players)) p?.pause();
    drawHint.hidden = false;
    drawHint.textContent = `"${anim}" 동작의 궤적을 교체본 위에 드래그해서 그리세요. 그린 길을 따라 나아갔다 돌아와요. (Esc 취소)`;
  }
  function stopDrawing() {
    drawing = null;
    replSide.classList.remove('drawing');
    drawHint.hidden = true;
    for (const p of Object.values(players)) if (p && playing) p.play();
  }
  function worldAt(ev) {
    const p = players.repl, c = p.canvas, r = c.getBoundingClientRect();
    const w = p.sceneRenderer.camera.screenToWorld(new spine.Vector3(ev.clientX - r.left, ev.clientY - r.top, 0), c.clientWidth, c.clientHeight);
    return { world: [w.x, w.y], screen: [ev.clientX - r.left, ev.clientY - r.top] };
  }
  replSide.addEventListener('pointerdown', (ev) => {
    if (!drawing || ev.target.tagName !== 'CANVAS') return;
    ev.preventDefault();
    ev.target.setPointerCapture(ev.pointerId);
    const a = worldAt(ev); drawing.pts = [a.world]; drawing.screen = [a.screen]; drawing.down = true;
  });
  replSide.addEventListener('pointermove', (ev) => {
    if (!drawing?.down) return;
    const a = worldAt(ev); drawing.pts.push(a.world); drawing.screen.push(a.screen);
  });
  replSide.addEventListener('pointerup', async () => {
    if (!drawing?.down) return;
    const { anim, pts } = drawing;
    stopDrawing();
    if (pts.length < 2) return;
    // Relative to the start, in the file's own units; thin to ≤ 24 evenly spaced points.
    const rep = state.project.replacements[asset.id];
    const k = rep.scale ?? 1;
    const step = Math.max(1, Math.floor(pts.length / 24));
    const rel = pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(([x, y]) => [(x - pts[0][0]) / k, (y - pts[0][1]) / k]);
    try {
      await api('PUT', `${repUrl()}/motion`, { animation: anim, points: rel });
      toast(`"${anim}" 동작을 그린 궤적으로 바꿨어요`);
      await state.loadProject(); await showReplacement();
      animSel.value = anim; setAnimation(anim);
    } catch (e) { toast(e.message, 'error'); }
  });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && drawing) stopDrawing(); });

  function motionList(rep) {
    const names = Object.keys(rep?.motions || {});
    if (!names.length) return null;
    return h('div', { class: 'motions' }, '그린 동작: ', names.map((n) => h('span', { class: 'chip' }, n, h('button', { class: 'link', 'aria-label': `${n} 궤적 지우기`, onclick: async () => {
      await api('PUT', `${repUrl()}/motion`, { animation: n, points: null });
      await state.loadProject(); await showReplacement();
    } }, ' ✕'))));
  }

  // ---- Finished pictures → character (also used by the AI panel)
  async function toPngPayload(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image(); img.src = url; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext('2d').drawImage(img, 0, 0);
      return { name: file.name.replace(/\.[^.]+$/, '') + '.png', b64: c.toDataURL('image/png').split(',')[1], url: c.toDataURL('image/png') };
    } finally { URL.revokeObjectURL(url); }
  }

  async function createCharacterFromImages(images, assign) {
    const r = await api('PUT', `${repUrl()}/from-images`, { images: images.map(({ name, b64 }) => ({ name, b64 })), assign });
    if (!r.ok) throw new Error(r.errors.join('\n'));
    await state.loadProject(); renderProjectPicker();
    toast('그림으로 캐릭터를 만들었어요');
    await showReplacement();
  }

  async function imagesFlow(fileList) {
    const images = [];
    for (const f of fileList) images.push(await toPngPayload(f));
    const gameNames = summaries.orig?.animations || [];
    const bases = images.map((im) => im.name.replace(/\.png$/i, ''));
    const guess = suggestMapping(gameNames, bases);
    const sels = {};
    const rows = gameNames.map((g) => {
      sels[g] = h('select', { 'aria-label': `${g}에 쓸 그림` },
        h('option', { value: '' }, `— 기본 그림 (${images[0].name}) —`),
        images.map((im, i) => h('option', { value: im.name, selected: guess[g] === bases[i] && i > 0 }, im.name)));
      return h('tr', {}, h('th', { scope: 'row' }, g), h('td', {}, sels[g]));
    });
    const panel = h('div', { class: 'drop images-flow' },
      h('strong', {}, `그림 ${images.length}장으로 캐릭터 만들기`),
      h('div', { class: 'thumbs' }, images.map((im) => h('figure', {}, h('img', { src: im.url, alt: '' }), h('figcaption', {}, im.name)))),
      images.length > 1 ? h('table', { class: 'match' }, h('tbody', {}, rows)) : h('p', { class: 'muted' }, '한 장이면 모든 동작에 이 그림을 쓰고, 동작마다 움직임(숨쉬기·돌진·피격·쓰러짐)을 자동으로 붙여요.'),
      h('p', {}, h('button', { class: images.length === 1 ? '' : 'primary', onclick: async (e) => {
        e.target.disabled = true;
        const assign = Object.fromEntries(Object.entries(sels).map(([g, sel]) => [g, sel.value]).filter(([, v]) => v));
        try { await createCharacterFromImages(images, assign); } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
      } }, images.length === 1 ? '간단히: 그림 통째로 움직이기' : '캐릭터 만들기'),
      images.length === 1 ? [' ', h('button', { class: 'primary', onclick: () => openPuppet(images[0]) }, '관절 잡아서 움직이기 (Claude)')] : null,
      ' ', h('button', { onclick: () => showReplacement() }, '취소')));
    replSide.querySelector('.drop')?.remove();
    replSide.append(panel);
  }

  // Layered PSD → layer table + joints → layered puppet
  async function psdFlow(file) {
    let doc;
    try { doc = await readPsdLayers(file); } catch (e) { return toast(`PSD를 읽지 못했습니다: ${e.message}`, 'error'); }
    const cell = Math.max(4, Math.round(doc.height / 28));
    const table = layerTable(doc.layers);
    const comp = compositeLayers(doc.width, doc.height, doc.layers);
    const url = comp.toDataURL('image/png');
    const editor = jointEditor({
      image: { name: file.name.replace(/\.psd$/i, '.png'), b64: url.split(',')[1], url, width: doc.width, height: doc.height },
      onCancel: () => showReplacement(),
      onCreate: async (joints, facing) => {
        const { pages, spots } = packLayers(doc.layers);
        const groups = table.groups();
        const parts = doc.layers.map((l, i) => ({ name: l.name, page: spots[i].page, rect: l.rect, pagePos: { x: spots[i].x, y: spots[i].y }, mask: layerMask(l.canvas, cell), bones: groups[i] }));
        const r = await api('PUT', `${repUrl()}/from-layers`, {
          canvas: { width: doc.width, height: doc.height }, parts, joints, facing,
          pages: pages.map((pg) => ({ name: pg.name, b64: pg.canvas.toDataURL('image/png').split(',')[1] })),
        });
        if (!r.ok) throw new Error(r.errors.join('\n'));
        await state.loadProject(); renderProjectPicker();
        toast(`레이어 ${parts.length}개로 부위별로 움직이는 캐릭터를 만들었어요`);
        await showReplacement();
      },
    });
    const panel = h('div', { class: 'drop joint-editor' },
      h('strong', {}, `PSD 레이어 ${doc.layers.length}개 (${doc.width}×${doc.height})`),
      h('p', { class: 'muted' }, '각 레이어가 따라 움직일 부위예요. "이름으로 자동"은 hair·face·handwear_l·legwear 같은 이름을 보고 정해요. 그다음 관절을 찍으세요.'),
      table.el, editor);
    replSide.querySelector('.drop')?.remove();
    replSide.append(panel);
  }

  async function openPuppet(im) {
    const img = new Image(); img.src = im.url; await img.decode();
    const editor = jointEditor({
      image: { name: im.name, b64: im.b64, url: im.url, width: img.naturalWidth, height: img.naturalHeight },
      onCancel: () => showReplacement(),
      onCreate: async (joints, facing) => {
        const r = await api('PUT', `${repUrl()}/from-puppet`, { image: { name: im.name, b64: im.b64 }, joints, mask: coverageMask(img), facing });
        if (!r.ok) throw new Error(r.errors.join('\n'));
        await state.loadProject(); renderProjectPicker();
        toast('관절대로 움직이는 캐릭터를 만들었어요. 아래 "말로 동작 만들기"로 동작을 만들어 보세요.');
        await showReplacement();
      },
    });
    replSide.querySelector('.drop')?.remove();
    replSide.append(editor);
  }

  const talkPanel = createTalkPanel({
    animations: () => summaries.orig?.animations || [],
    rep: () => state.project?.replacements?.[asset.id],
    repUrl,
    onPreview: (n) => { animSel.value = n; setAnimation(n); },
    onChange: async (n) => { await state.loadProject(); await showReplacement(); talkPanel.render(); animSel.value = n; setAnimation(n); },
  });

  async function showReplacement() {
    players.repl?.dispose?.(); players.repl = null; summaries.repl = null;
    const rep = state.project?.replacements?.[asset.id];
    const head = h('div', { class: 'who' }, '교체본', h('small', {}, rep ? `${rep.skel} · 페이지 ${rep.pages.length}장${rep.convertedFrom ? ` · ${rep.convertedFrom}에서 변환` : ''}` : ''));
    replEl.replaceChildren();
    if (!rep) {
      replSide.replaceChildren(head, dropZone());
      partsMap.setSides({ repl: null });
      refreshAnimations(); renderChecks(); renderMatching(null); renderEffects();
      return;
    }
    const tools = h('div', { class: 'tools' },
      h('button', { title: '선택한 동작의 궤적을 마우스로 그려요', onclick: () => (drawing ? stopDrawing() : startDrawing()) }, '동작 그리기'),
      h('button', { onclick: () => { replSide.querySelector('.drop') ? null : replSide.append(dropZone()); } }, '다시 올리기'),
      h('button', { onclick: async () => {
        if (!confirm('이 에셋의 교체본을 프로젝트에서 뺄까요? 올린 파일도 지워집니다.')) return;
        await api('DELETE', `/api/projects/${state.project.id}/replacements/${encodeURIComponent(asset.id)}`);
        await state.loadProject(); renderProjectPicker(); showReplacement();
      } }, '교체 해제'));
    replSide.replaceChildren(...[head, tools, scaleControls(rep), replEl, markerLayers.repl, replMissing, drawHint, motionList(rep)].filter(Boolean));
    // A fresh path segment each time: the Spine player caches textures by URL, and atlas pages resolve relative to the atlas.
    const rbase = `/api/projects/${state.project.id}/replacements/${encodeURIComponent(asset.id)}/v/${Date.now()}/`;
    try {
      const p = await mountPlayer(replEl, { skel: rbase + encodeURIComponent(rep.skel), atlas: rbase + encodeURIComponent(rep.atlas) });
      players.repl = p;
      summaries.repl = summarize(p.skeleton.data, setupBounds(p));
      if (rep.scale === undefined && summaries.orig && summaries.repl.height > 0) {
        // First time: match the original's height so the character is the right size in combat.
        return saveScale(summaries.orig.height / summaries.repl.height);
      }
      refreshAnimations();
      setAnimation(current || firstAnimation(summaries.repl.animations));
      renderChecks();
      renderEffects();
      partsMap.setSides({ repl: { label: '교체본', basedOnOriginal: !!rep.basedOnOriginal, atlasUrl: rbase + encodeURIComponent(rep.atlas), pageUrl: (n) => rbase + encodeURIComponent(n), player: () => players.repl } });
      await renderMatching(rep);
    } catch (e) {
      renderChecks([`교체본을 재생하지 못했습니다: ${e.message}`]);
    }
  }

  view.append(
    h('div', { class: 'editor-head' },
      h('h1', {}, displayName(asset)),
      h('span', { class: 'crumbs' }, h('a', { href: '#/assets' }, '에셋'), ` / ${CATEGORY_LABEL[asset.category]}`)),
    h('div', { class: 'stage' },
      h('div', { class: 'side' }, h('div', { class: 'who' }, '원본', h('small', {}, `페이지 ${asset.pages.length}장`)), origEl, markerLayers.orig, origMissing),
      replSide),
    h('div', { class: 'controls' }, h('label', {}, '애니메이션', animSel), playBtn,
      state.project ? h('span', { class: 'muted' }, `모드 프로젝트: ${state.project.name}`) : h('button', { onclick: createProjectFlow }, '모드 프로젝트 만들기')),
    h('div', { class: 'panels' },
      h('section', {}, h('h2', {}, '동작 매칭'), matchBox, h('h2', {}, '이펙트 위치'), effectBox, h('h2', {}, '검사 결과'), checks),
      h('section', {}, h('h2', {}, '원본 정보'),
        h('dl', { class: 'facts' },
          h('dt', {}, '경로'), h('dd', {}, asset.folder),
          h('dt', {}, '스켈레톤'), h('dd', {}, h('a', { href: base + basename(asset.skelPath), download: basename(asset.skelPath) }, basename(asset.skelPath))),
          h('dt', {}, 'atlas'), h('dd', {}, h('a', { href: base + basename(asset.atlasPath), download: basename(asset.atlasPath) }, basename(asset.atlasPath))),
          h('dt', {}, '페이지'), h('dd', {}, asset.pages.map((p, i) => [i ? ', ' : '', h('a', { href: base + basename(p), target: '_blank' }, basename(p))])),
          h('dt', {}, '씬'), h('dd', {}, asset.scenes.join(', ') || '없음'),
          h('dt', {}, '이펙트 본/슬롯'), h('dd', {}, [...refs.bones, ...refs.slots].join(', ') || '없음')))),
    h('section', { class: 'full' }, h('h2', {}, '말로 동작 만들기 (Claude)'), talkPanel.el),
    h('section', { class: 'full' }, h('h2', {}, 'AI로 다시 칠하기'), repaintPanel.el),
    h('section', { class: 'full' }, h('h2', {}, '부위 지도'), partsMap.el),
  );
  renderChecks();
  await loadOriginal().catch((e) => { origMissing.hidden = false; origMissing.textContent = `원본을 재생하지 못했습니다: ${e.message}`; });
  repaintPanel.render();
  talkPanel.render();
  await showReplacement();
}
