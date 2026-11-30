import { h, state } from '../app.js';

export const CATEGORY_LABEL = {
  characters: '전투 캐릭터',
  character_select: '캐릭터 선택 화면',
  rest_site: '휴식처',
  merchant: '상점',
  monsters: '몬스터',
};
const TABS = [
  { key: 'all', label: '전체', cats: Object.keys(CATEGORY_LABEL) },
  { key: 'chars', label: '캐릭터', cats: ['characters', 'character_select', 'rest_site', 'merchant'] },
  { key: 'monsters', label: '몬스터', cats: ['monsters'] },
];

export const assetUrl = (id) => `/api/assets/${encodeURIComponent(id)}`;
export const displayName = (a) => {
  const folder = a.folder.split('/').pop();
  return folder === a.name ? a.name : `${folder} / ${a.name}`;
};

export async function renderBrowser(view) {
  const catalog = await state.loadCatalog();
  let tab = sessionStorage.getItem('tab') || 'all';
  const search = h('input', { type: 'search', placeholder: '이름으로 찾기 (예: ironclad, architect)', 'aria-label': '에셋 검색', value: sessionStorage.getItem('q') || '' });
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '분류' });
  const results = h('div');
  const replaced = new Set(Object.keys(state.project?.replacements || {}));

  function draw() {
    seg.replaceChildren(...TABS.map((t) => h('button', { 'aria-pressed': String(t.key === tab), onclick: () => { tab = t.key; sessionStorage.setItem('tab', tab); draw(); } }, t.label)));
    const q = search.value.trim().toLowerCase();
    sessionStorage.setItem('q', search.value);
    const cats = TABS.find((t) => t.key === tab).cats;
    const shown = catalog.filter((a) => cats.includes(a.category) && (!q || a.id.toLowerCase().includes(q)));
    results.replaceChildren(
      ...cats.map((c) => {
        const items = shown.filter((a) => a.category === c);
        if (!items.length) return null;
        return h('section', { class: 'group' },
          h('h2', {}, `${CATEGORY_LABEL[c]} `, h('span', { class: 'muted' }, `${items.length}`)),
          h('div', { class: 'list' }, items.map((a) => h('a', { class: 'item', href: `#/asset/${encodeURIComponent(a.id)}` },
            h('img', { src: `${assetUrl(a.id)}/thumb`, alt: '', loading: 'lazy' }),
            h('span', { class: 'name', title: a.id }, displayName(a)),
            replaced.has(a.id) ? h('span', { class: 'badge' }, '교체본 있음') : null))));
      }),
      shown.length ? null : h('p', { class: 'muted' }, `"${search.value}"와 일치하는 에셋이 없습니다.`),
    );
  }
  search.addEventListener('input', draw);

  view.append(
    h('h1', {}, '교체할 에셋 고르기'),
    h('div', { class: 'filters' }, seg, search, h('span', { class: 'muted' }, `Spine 애니메이션 ${catalog.length}개`)),
    results);
  draw();
}
