import { api, h, toast, state, createProjectFlow, renderProjectPicker } from '../app.js';
import { displayName, CATEGORY_LABEL } from './browser.js';

const FIELDS = [
  { key: 'name', label: '모드 이름' },
  { key: 'author', label: '만든 사람' },
  { key: 'version', label: '버전' },
  { key: 'description', label: '설명' },
];

export async function renderMod(view) {
  const project = await state.loadProject();
  if (!project) {
    view.append(
      h('h1', {}, '모드'),
      h('p', { class: 'muted' }, '교체본을 모아 게임에 설치할 모드 프로젝트가 아직 없습니다.'),
      h('button', { class: 'primary', onclick: createProjectFlow }, '모드 프로젝트 만들기'));
    return;
  }
  const catalog = await state.loadCatalog().catch(() => []);
  const status = await api('GET', `/api/projects/${project.id}/status`);
  const inputs = {};
  const log = h('pre', { class: 'log', hidden: true });
  const busy = (btn, on) => { btn.disabled = on; };
  const rerender = () => { view.replaceChildren(); return renderMod(view); };

  const ids = Object.keys(project.replacements);
  const installBtn = h('button', { class: 'primary', disabled: !ids.length || !status.modsDir, onclick: async () => {
    busy(installBtn, true);
    try {
      await saveMeta();
      const r = await api('POST', `/api/projects/${project.id}/install`);
      toast(`설치했습니다: 교체본 ${r.replacements}개, 파일 ${r.fileCount}개`);
      await rerender();
    } catch (e) { toast(e.message, 'error'); busy(installBtn, false); }
  } }, status.installed ? '다시 빌드해서 설치' : '빌드해서 설치');

  const uninstallBtn = status.installed ? h('button', { onclick: async () => {
    if (!confirm(`${status.installPath} 폴더를 지웁니다. 게임에서 이 모드가 빠집니다.`)) return;
    try { await api('POST', `/api/projects/${project.id}/uninstall`); toast('설치를 제거했습니다'); await rerender(); }
    catch (e) { toast(e.message, 'error'); }
  } }, '설치 제거') : null;

  async function saveMeta() {
    const body = Object.fromEntries(FIELDS.map((f) => [f.key, inputs[f.key].value.trim()]));
    state.project = await api('PUT', `/api/projects/${project.id}`, body);
    renderProjectPicker();
  }

  view.append(...[
    h('h1', {}, project.name),
    h('p', { class: 'muted' }, `모드 ID ${project.id} · 게임은 시작할 때 모드를 읽으므로, 설치 후 게임을 다시 실행해야 바뀐 모습이 보입니다.`),

    h('h2', {}, '설치 상태'),
    h('dl', { class: 'facts' },
      h('dt', {}, '상태'), h('dd', { class: status.installed ? 'okc' : 'muted' }, status.installed ? '✔ 설치됨' : '설치 안 됨'),
      h('dt', {}, '설치 위치'), h('dd', {}, status.installPath || (status.modsDir ? `${status.modsDir}` : h('a', { href: '#/settings' }, '설정에서 모드 폴더를 지정하세요'))),
      h('dt', {}, '마지막 빌드'), h('dd', {}, status.builtAt ? new Date(status.builtAt).toLocaleString() : '없음')),
    h('p', { class: 'controls' }, installBtn, uninstallBtn,
      h('button', { onclick: async () => {
        const { lines } = await api('GET', '/api/log');
        log.hidden = false;
        log.textContent = lines.length ? lines.join('\n') : '모드 관련 로그가 없습니다. 게임을 설치 후 다시 실행했는지 확인하세요.';
      } }, '게임 로그 확인')),
    log,

    h('h2', {}, `교체본 ${ids.length}개`),
    ids.length
      ? h('ul', { class: 'checks' }, ids.map((aid) => {
        const a = catalog.find((x) => x.id === aid);
        const r = project.replacements[aid];
        return h('li', { class: a ? 'pass' : 'error' },
          h('a', { href: `#/asset/${encodeURIComponent(aid)}` }, a ? `${displayName(a)} (${CATEGORY_LABEL[a.category]})` : aid),
          h('span', { class: 'detail' }, a ? `${r.skel} · 페이지 ${r.pages.length}장 · ${new Date(r.updatedAt).toLocaleString()}` : '현재 게임에 없는 에셋이라 빌드할 수 없습니다'));
      }))
      : h('p', { class: 'muted' }, '아직 교체본이 없습니다. ', h('a', { href: '#/assets' }, '에셋에서 교체할 캐릭터나 몬스터를 고르세요.')),

    h('h2', {}, '모드 정보'),
    h('p', { class: 'muted' }, '게임의 모드 목록에 이 정보가 표시됩니다.'),
    h('div', { class: 'paths' }, FIELDS.flatMap((f) => {
      inputs[f.key] = h('input', { type: 'text', value: project[f.key] || '', 'aria-label': f.label });
      return [h('label', {}, f.label), inputs[f.key], h('span')];
    })),
    h('p', {}, h('button', { onclick: async () => { try { await saveMeta(); toast('모드 정보를 저장했습니다'); } catch (e) { toast(e.message, 'error'); } } }, '모드 정보 저장')),
  ].filter(Boolean));
}
