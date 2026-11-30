import { api, h, toast, state, onLeave, createProjectFlow, renderProjectPicker } from '../app.js';
import { assetUrl, displayName, CATEGORY_LABEL } from './browser.js';
import { compare, summarize } from './validate.js';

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

// Same camera for both players so sizes are comparable. Ground (y = bottom of original) sits on the stage line.
function applyViewport(player, b) {
  player.config.viewport = {
    x: b.x - b.width * 0.35, y: b.y - b.height * 0.2, width: b.width * 1.7, height: b.height * 1.5,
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

  onLeave(() => { for (const p of Object.values(players)) p?.dispose?.(); });

  function setAnimation(name) {
    current = name;
    for (const [k, p] of Object.entries(players)) {
      if (!p) continue;
      const has = summaries[k].animations.includes(name);
      (k === 'orig' ? origMissing : replMissing).hidden = has;
      (k === 'orig' ? origMissing : replMissing).textContent = has ? '' : `"${name}" 애니메이션이 없습니다`;
      if (has) { p.setAnimation(name, true); if (playing) p.play(); else p.pause(); }
    }
  }

  function refreshAnimations() {
    const names = [...new Set([...(summaries.orig?.animations || []), ...(summaries.repl?.animations || [])])];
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
    applyViewport(p, bounds);
    current = firstAnimation(summaries.orig.animations);
    refreshAnimations();
    setAnimation(current);
  }

  function dropZone() {
    const input = h('input', { type: 'file', multiple: true, accept: '.skel,.json,.atlas,.png', hidden: true, onchange: () => upload(input.files) });
    const zone = h('div', { class: 'drop' },
      h('strong', {}, 'Spine 파일을 여기에 놓으세요'),
      h('span', {}, '.skel 또는 .json 1개 + .atlas 1개 + atlas가 쓰는 .png 전부'),
      h('span', { class: 'muted' }, 'Spine 4.0·4.1 파일은 4.2로 자동 변환됩니다'),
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
    try {
      const files = await filesToPayload([...fileList]);
      const r = await api('PUT', `/api/projects/${state.project.id}/replacements/${encodeURIComponent(asset.id)}`, { files });
      if (!r.ok) { renderChecks(r.errors); toast('교체본을 저장하지 못했습니다. 아래 오류를 확인하세요.', 'error'); return; }
      await state.loadProject();
      renderProjectPicker();
      toast(r.convertedFrom ? `Spine ${r.convertedFrom} 파일을 4.2로 변환해서 저장했습니다` : '교체본을 저장했습니다');
      await showReplacement();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function showReplacement() {
    players.repl?.dispose?.(); players.repl = null; summaries.repl = null;
    const rep = state.project?.replacements?.[asset.id];
    const head = h('div', { class: 'who' }, '교체본', h('small', {}, rep ? `${rep.skel} · 페이지 ${rep.pages.length}장${rep.convertedFrom ? ` · ${rep.convertedFrom}에서 변환` : ''}` : ''));
    replEl.replaceChildren();
    if (!rep) {
      replSide.replaceChildren(head, dropZone());
      refreshAnimations(); renderChecks();
      return;
    }
    const tools = h('div', { class: 'tools' },
      h('button', { onclick: () => { replSide.querySelector('.drop') ? null : replSide.append(dropZone()); } }, '다시 올리기'),
      h('button', { onclick: async () => {
        if (!confirm('이 에셋의 교체본을 프로젝트에서 뺄까요? 올린 파일도 지워집니다.')) return;
        await api('DELETE', `/api/projects/${state.project.id}/replacements/${encodeURIComponent(asset.id)}`);
        await state.loadProject(); renderProjectPicker(); showReplacement();
      } }, '교체 해제'));
    replSide.replaceChildren(head, tools, replEl, replMissing);
    const rbase = `/api/projects/${state.project.id}/replacements/${encodeURIComponent(asset.id)}/`;
    try {
      const p = await mountPlayer(replEl, { skel: rbase + encodeURIComponent(rep.skel), atlas: rbase + encodeURIComponent(rep.atlas) });
      players.repl = p;
      summaries.repl = summarize(p.skeleton.data, setupBounds(p));
      if (bounds) applyViewport(p, bounds);
      refreshAnimations();
      setAnimation(current && summaries.repl.animations.includes(current) ? current : current || firstAnimation(summaries.repl.animations));
      renderChecks();
    } catch (e) {
      renderChecks([`교체본을 재생하지 못했습니다: ${e.message}`]);
    }
  }

  view.append(
    h('div', { class: 'editor-head' },
      h('h1', {}, displayName(asset)),
      h('span', { class: 'crumbs' }, h('a', { href: '#/assets' }, '에셋'), ` / ${CATEGORY_LABEL[asset.category]}`)),
    h('div', { class: 'stage' },
      h('div', { class: 'side' }, h('div', { class: 'who' }, '원본', h('small', {}, `페이지 ${asset.pages.length}장`)), origEl, origMissing),
      replSide),
    h('div', { class: 'controls' }, h('label', {}, '애니메이션', animSel), playBtn,
      state.project ? h('span', { class: 'muted' }, `모드 프로젝트: ${state.project.name}`) : h('button', { onclick: createProjectFlow }, '모드 프로젝트 만들기')),
    h('div', { class: 'panels' },
      h('section', {}, h('h2', {}, '검사 결과'), checks),
      h('section', {}, h('h2', {}, '원본 정보'),
        h('dl', { class: 'facts' },
          h('dt', {}, '경로'), h('dd', {}, asset.folder),
          h('dt', {}, '스켈레톤'), h('dd', {}, h('a', { href: base + basename(asset.skelPath), download: basename(asset.skelPath) }, basename(asset.skelPath))),
          h('dt', {}, 'atlas'), h('dd', {}, h('a', { href: base + basename(asset.atlasPath), download: basename(asset.atlasPath) }, basename(asset.atlasPath))),
          h('dt', {}, '페이지'), h('dd', {}, asset.pages.map((p, i) => [i ? ', ' : '', h('a', { href: base + basename(p), target: '_blank' }, basename(p))])),
          h('dt', {}, '씬'), h('dd', {}, asset.scenes.join(', ') || '없음'),
          h('dt', {}, '이펙트 본/슬롯'), h('dd', {}, [...refs.bones, ...refs.slots].join(', ') || '없음')))),
  );
  renderChecks();
  await loadOriginal().catch((e) => { origMissing.hidden = false; origMissing.textContent = `원본을 재생하지 못했습니다: ${e.message}`; });
  await showReplacement();
}
