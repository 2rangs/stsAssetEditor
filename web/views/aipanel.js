// "AI로 다시 칠하기" panel: capture the original in a few poses, have NovelAI redraw them, cut the result
// back into the original parts, preview, then write the pages into an original-based replacement.
import { api, h, toast } from '../app.js';
import { parseAtlasRegions } from './partsmap-core.js';
import { renderPose, reproject, mergeRepaints, composePages, posedSkeleton } from './repaint.js';

const W = 768, H = 1024; // ≤ 1MP: NovelAI's cheaper size class
const PRESETS = [
  ['미소녀 기사', '1girl, solo, adult woman, anime style, cute face, long hair, fantasy knight armor, holding sword, full body, white background, simple background'],
  ['마법소녀', '1girl, solo, adult woman, anime style, magical girl outfit, frills, ribbons, full body, white background, simple background'],
  ['메이드 전사', '1girl, solo, adult woman, anime style, maid outfit, armored gauntlets, full body, white background, simple background'],
];
const NEGATIVE = 'nsfw, nude, cleavage, child, loli, lowres, bad anatomy, extra limbs, missing limbs, text, watermark, signature, background scenery';

const toB64 = (c) => c.toDataURL('image/png').split(',')[1];
async function imageFromB64(b64) { const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode(); return i; }
function recolor(c) {
  const f = document.createElement('canvas'); f.width = c.width; f.height = c.height;
  const g = f.getContext('2d'); g.filter = 'hue-rotate(160deg) saturate(1.5)'; g.drawImage(c, 0, 0); return f;
}

/**
 * opts: { data: () => original SkeletonData, base: original files URL prefix, atlasName,
 *         applyPages: async (Map pageName → canvas) => void }
 */
export function createRepaintPanel({ data, base, atlasName, applyPages }) {
  const el = h('div', { class: 'aipanel' });
  let ai = null; // { tokenSet, model }
  let atlasPages = null, pages = null;
  let result = null; // { pages: Map, previews: [...] }

  async function loadOriginal() {
    if (atlasPages) return;
    atlasPages = parseAtlasRegions(await (await fetch(base + atlasName)).text());
    pages = new Map();
    for (const p of atlasPages) { const i = new Image(); i.src = base + encodeURIComponent(p.name); await i.decode(); pages.set(p.name, i); }
  }

  function poseList() {
    const d = data();
    const at = (name, f) => { const a = d.findAnimation(name); return a ? { label: name, anim: name, time: a.duration * f } : null; };
    return [{ label: '기본 자세', anim: null, time: 0 }, at('attack', 0.45), at('die', 0.6)].filter(Boolean);
  }

  async function render() {
    ai = (await api('GET', '/api/config')).novelai;
    const prompt = h('textarea', { rows: 3, 'aria-label': '그릴 모습 (프롬프트)' }, PRESETS[0][1]);
    const negative = h('textarea', { rows: 2, 'aria-label': '피할 것 (네거티브)' }, NEGATIVE);
    const strength = h('input', { type: 'range', min: 0.3, max: 0.85, step: 0.05, value: 0.55, 'aria-label': '원본 모양 유지 정도' });
    const poses = poseList().map((p) => ({ ...p, box: h('input', { type: 'checkbox', checked: true }) }));
    const out = h('div', { class: 'ai-results' });

    async function run(useAI) {
      const chosen = poses.filter((p) => p.box.checked);
      if (!chosen.length) return toast('자세를 하나 이상 고르세요', 'error');
      await loadOriginal();
      out.replaceChildren(h('p', { class: 'muted' }, useAI ? `NovelAI에 ${chosen.length}번 요청하는 중… (자세마다 한 장)` : '색만 바꿔서 시험하는 중…'));
      try {
        const reps = [], shots = [];
        for (const p of chosen) {
          const r = renderPose(posedSkeleton(data(), p.anim, p.time), pages, atlasPages, W, H, { background: '#ffffff' });
          let painted;
          if (useAI) {
            const res = await api('POST', '/api/ai/generate', { prompt: prompt.value, negative: negative.value, width: W, height: H, image: toB64(r.canvas), strength: Number(strength.value) });
            painted = await imageFromB64(res.images[0]);
          } else painted = recolor(r.canvas);
          reps.push(reproject(r, painted));
          shots.push([r.canvas, painted, p.label]);
        }
        const newPages = composePages(pages, mergeRepaints(reps));
        const pages2 = new Map(pages); for (const [k, v] of newPages) pages2.set(k, v);
        const previews = [null, ['attack', 0.45], ['die', 1.0], ['hurt', 0.2]].filter((x) => !x || data().findAnimation(x[0]))
          .map((x) => renderPose(posedSkeleton(data(), x?.[0], x?.[1]), pages2, atlasPages, 384, 512, { background: '#ffffff' }).canvas);
        result = { pages: newPages };
        const thumb = (c) => { c.className = 'ai-thumb'; return c; };
        out.replaceChildren(
          h('h3', {}, 'AI가 그린 그림'),
          h('div', { class: 'ai-row' }, shots.map(([cap, pt, label]) => h('figure', {}, h('div', { class: 'pair' }, thumb(cap), thumb(pt)), h('figcaption', {}, label)))),
          h('h3', {}, '원본 뼈대에 입힌 결과 (여러 동작)'),
          h('div', { class: 'ai-row' }, previews.map(thumb)),
          h('p', { class: 'muted' }, `바뀌는 텍스처: ${[...newPages.keys()].join(', ')}. 고른 자세에서 보이지 않은 조각은 원래 그림이 남아요.`),
          h('p', {}, h('button', { class: 'primary', onclick: async (e) => {
            e.target.disabled = true;
            try { await applyPages(result.pages); toast('다시 칠한 그림을 교체본에 적용했어요'); } catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
          } }, '이 결과를 교체본에 적용'), ' ', h('button', { onclick: () => run(useAI) }, '다시 만들기')));
      } catch (err) {
        out.replaceChildren(h('p', { class: 'err' }, err.message));
      }
    }

    el.replaceChildren(
      h('p', { class: 'muted' }, '원본 캐릭터를 몇 가지 자세로 그려 AI에게 다시 그리게 한 뒤, 원본 조각에 잘라 넣어요. 뼈대·애니메이션·타격 신호는 그대로이고 그림만 바뀌어요.'),
      h('div', { class: 'chips' }, PRESETS.map(([label, text]) => h('button', { class: 'chip', onclick: () => { prompt.value = text; } }, label))),
      h('label', { class: 'stack' }, '그릴 모습', prompt),
      h('label', { class: 'stack' }, '피할 것', negative),
      h('div', { class: 'controls' },
        h('label', {}, '원본 모양 유지 ', strength, ' 자유롭게'),
        h('span', {}, '자세: ', poses.map((p) => h('label', { class: 'check' }, p.box, ` ${p.label}`)))),
      h('p', { class: 'controls' },
        h('button', { class: 'primary', disabled: !ai?.tokenSet, onclick: () => run(true) }, `AI로 다시 칠하기 (${ai?.model || 'NovelAI'})`),
        h('button', { onclick: () => run(false) }, '색만 바꿔 시험하기 (무료)'),
        ai?.tokenSet ? h('span', { class: 'muted' }, '자세 하나당 한 번 생성되고 Anlas가 쓰일 수 있어요.') : h('a', { href: '#/settings' }, 'NovelAI 토큰을 설정하면 AI로 칠할 수 있어요')),
      out);
  }

  return { el, render };
}
