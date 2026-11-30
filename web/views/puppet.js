// Joint editor (picture → puppet rig) and the "말로 동작 만들기" panel.
import { api, h, toast } from '../app.js';

const JOINTS = ['head', 'neck', 'pelvis', 'shoulder_l', 'elbow_l', 'hand_l', 'shoulder_r', 'elbow_r', 'hand_r',
  'hip_l', 'knee_l', 'foot_l', 'hip_r', 'knee_r', 'foot_r', 'weapon_tip'];
const LABEL = {
  head: '머리', neck: '목', pelvis: '골반', shoulder_l: '왼쪽 어깨', elbow_l: '왼쪽 팔꿈치', hand_l: '왼손',
  shoulder_r: '오른쪽 어깨', elbow_r: '오른쪽 팔꿈치', hand_r: '오른손', hip_l: '왼쪽 엉덩이', knee_l: '왼쪽 무릎', foot_l: '왼발',
  hip_r: '오른쪽 엉덩이', knee_r: '오른쪽 무릎', foot_r: '오른발', weapon_tip: '무기 끝',
};
const BONES = [['head', 'neck'], ['neck', 'pelvis'], ['shoulder_l', 'elbow_l'], ['elbow_l', 'hand_l'], ['shoulder_r', 'elbow_r'], ['elbow_r', 'hand_r'],
  ['hip_l', 'knee_l'], ['knee_l', 'foot_l'], ['hip_r', 'knee_r'], ['knee_r', 'foot_r'], ['hand_r', 'weapon_tip'], ['neck', 'shoulder_l'], ['neck', 'shoulder_r'], ['pelvis', 'hip_l'], ['pelvis', 'hip_r']];

// Which grid cells the picture covers (any pixel with alpha > 16). ~1/28 of the height per cell.
export function coverageMask(img) {
  const W = img.naturalWidth, H = img.naturalHeight;
  const cell = Math.max(4, Math.round(H / 28));
  const cols = Math.ceil(W / cell), rows = Math.ceil(H / cell);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const a = g.getImageData(0, 0, W, H).data;
  // Same cell size as the server (image size / cell count), so the mesh tiles the picture exactly.
  const cw = W / cols, ch = H / rows;
  const cells = new Array(cols * rows).fill(0);
  for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) if (a[(y * W + x) * 4 + 3] > 16) cells[Math.min(rows - 1, Math.floor(y / ch)) * cols + Math.min(cols - 1, Math.floor(x / cw))] = 1;
  return { cols, rows, cells };
}

/** image: { name, b64, url, width, height }; onCreate(joints, mask, facing) */
export function jointEditor({ image, onCreate, onCancel }) {
  const joints = {};
  let facing = 'right';
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${image.width} ${image.height}`);
  svg.setAttribute('class', 'joint-svg');
  const status = h('p', { class: 'muted' }, '"Claude로 관절 찾기"를 누르거나, 아래 목록에서 관절을 고른 뒤 그림을 클릭해 찍으세요. 점은 끌어서 옮길 수 있어요.');
  let selected = 'head';
  const list = h('div', { class: 'joint-list' });

  function draw() {
    svg.replaceChildren();
    const img = document.createElementNS(NS, 'image');
    img.setAttribute('href', image.url); img.setAttribute('width', image.width); img.setAttribute('height', image.height);
    svg.append(img);
    const r = Math.max(4, image.height / 90);
    for (const [a, b] of BONES) if (joints[a] && joints[b]) {
      const l = document.createElementNS(NS, 'line');
      l.setAttribute('x1', joints[a][0]); l.setAttribute('y1', joints[a][1]); l.setAttribute('x2', joints[b][0]); l.setAttribute('y2', joints[b][1]);
      l.setAttribute('class', 'bone'); l.setAttribute('stroke-width', r / 2); svg.append(l);
    }
    for (const j of JOINTS) if (joints[j]) {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', joints[j][0]); c.setAttribute('cy', joints[j][1]); c.setAttribute('r', r);
      c.setAttribute('class', `joint ${j === selected ? 'sel' : ''} ${j.endsWith('_l') ? 'l' : j.endsWith('_r') ? 'r' : ''}`);
      c.dataset.joint = j;
      const t = document.createElementNS(NS, 'title'); t.textContent = LABEL[j]; c.append(t);
      svg.append(c);
    }
    list.replaceChildren(...JOINTS.map((j) => h('button', { class: `chip ${joints[j] ? 'set' : ''}`, 'aria-pressed': String(j === selected), onclick: () => { selected = j; draw(); } }, LABEL[j])));
  }
  const toImage = (ev) => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return [Math.round(q.x), Math.round(q.y)]; };
  let dragging = null;
  svg.addEventListener('pointerdown', (ev) => {
    const j = ev.target.dataset?.joint;
    if (j) { dragging = j; selected = j; svg.setPointerCapture(ev.pointerId); return; }
    joints[selected] = toImage(ev);
    const next = JOINTS.find((k) => !joints[k]); if (next) selected = next;
    draw();
  });
  svg.addEventListener('pointermove', (ev) => { if (dragging) { joints[dragging] = toImage(ev); draw(); } });
  svg.addEventListener('pointerup', () => { dragging = null; });

  const askBtn = h('button', { onclick: async () => {
    askBtn.disabled = true; status.textContent = 'Claude가 그림을 보고 관절을 찾는 중…';
    try {
      const r = await api('POST', '/api/ai/joints', { image: image.b64, width: image.width, height: image.height });
      Object.assign(joints, r.joints); facing = r.facing || facing;
      status.textContent = `찾았어요 (바라보는 방향: ${facing === 'right' ? '오른쪽' : '왼쪽'}). 틀린 점은 끌어서 고치세요.${r.notes ? ` · ${r.notes}` : ''}`;
      draw();
    } catch (e) { status.textContent = e.message; toast(e.message, 'error'); }
    askBtn.disabled = false;
  } }, 'Claude로 관절 찾기');
  const makeBtn = h('button', { class: 'primary', onclick: async () => {
    if (!joints.pelvis || !joints.neck) return toast('골반과 목은 꼭 찍어야 해요', 'error');
    makeBtn.disabled = true;
    try { await onCreate({ ...joints }, facing); } catch (e) { toast(e.message, 'error'); makeBtn.disabled = false; }
  } }, '관절대로 캐릭터 만들기');

  draw();
  return h('div', { class: 'drop joint-editor' },
    h('strong', {}, '관절 잡아서 움직이는 캐릭터 만들기'), status,
    h('div', { class: 'joint-body' }, svg, list),
    h('p', {}, askBtn, ' ', makeBtn, ' ', h('button', { onclick: onCancel }, '취소')));
}

const PRESETS = ['칼을 머리 위로 크게 들었다가 위에서 아래로 힘껏 내려찍고, 반동으로 살짝 튕긴 뒤 제자리로', '몸을 낮췄다가 앞으로 빠르게 찌르고 돌아오기', '몸을 비틀어 한 바퀴 회전하며 베기',
  '양손을 앞으로 모아 마법을 모았다가 앞으로 내뻗기', '뒤로 밀려나며 몸이 꺾였다가 돌아오기', '무릎이 꺾이며 뒤로 쓰러지기', '가볍게 숨 쉬며 어깨와 머리가 살짝 움직이기'];

/** animations(): game animation names; rep(): current replacement; onChange(): reload after an edit */
export function createTalkPanel({ animations, rep, repUrl, onChange, onPreview }) {
  const el = h('div', { class: 'talk' });
  function render() {
    const r = rep();
    if (!r) { el.replaceChildren(h('p', { class: 'muted' }, '교체본을 먼저 올리면 Claude에게 말로 동작을 만들어 달라고 할 수 있어요.')); return; }
    const names = animations();
    const anim = h('select', { 'aria-label': '만들 동작' }, names.map((n) => h('option', { value: n }, `${n}${r.customAnimations?.[n] ? ' ✦' : ''}`)));
    const desc = h('textarea', { rows: 3, placeholder: '예: 칼을 머리 위로 들었다가 위에서 아래로 힘껏 내려찍기', 'aria-label': '원하는 동작 설명' });
    const status = h('p', { class: 'muted' });
    const current = () => r.customAnimations?.[anim.value];
    const showCurrent = () => {
      const c = current();
      status.textContent = c ? `지금: ${c.summary || c.description} (키 ${c.keys.length}개)` : '아직 이 동작은 원래 움직임이에요.';
      refineBox.hidden = !c; undoBtn.hidden = !c;
    };
    anim.addEventListener('change', () => { showCurrent(); onPreview?.(anim.value); });
    const run = async (feedback) => {
      const body = { animation: anim.value, description: feedback ? '' : desc.value.trim(), feedback: feedback || '' };
      if (!feedback && !body.description) return toast('원하는 동작을 적어 주세요', 'error');
      status.textContent = 'Claude가 키프레임을 짜는 중… (보통 10~40초)';
      try {
        const res = await api('POST', `${repUrl()}/ai-animate`, body);
        toast(`"${anim.value}" 동작을 만들었어요: ${res.summary}`);
        await onChange(anim.value);
      } catch (e) { status.textContent = e.message; toast(e.message, 'error'); }
    };
    const refine = h('input', { type: 'text', placeholder: '예: 더 세게, 더 빠르게, 내려찍을 때 몸도 숙여', 'aria-label': '다듬을 내용' });
    const refineBox = h('p', { class: 'controls', hidden: true }, refine, h('button', { onclick: () => refine.value.trim() && run(refine.value.trim()) }, '말로 다듬기'));
    const undoBtn = h('button', { hidden: true, onclick: async () => { await api('PUT', `${repUrl()}/custom-animation`, { animation: anim.value, spec: null }); await onChange(anim.value); } }, '원래 움직임으로');
    el.replaceChildren(
      h('p', { class: 'muted' }, 'Claude가 뼈대를 보고 설명대로 키프레임을 만들어요. 동작 길이와 타격 신호 시점은 게임에 맞춰져요. 요청마다 Claude API 사용량이 과금돼요.'),
      h('div', { class: 'controls' }, h('label', {}, '동작 ', anim)),
      h('div', { class: 'chips' }, PRESETS.map((p) => h('button', { class: 'chip', onclick: () => { desc.value = p; } }, p.length > 14 ? `${p.slice(0, 14)}…` : p))),
      desc,
      h('p', { class: 'controls' }, h('button', { class: 'primary', onclick: () => run('') }, 'Claude로 동작 만들기'), undoBtn),
      refineBox, status);
    showCurrent();
  }
  return { el, render };
}
