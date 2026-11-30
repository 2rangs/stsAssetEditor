import { api, h, toast, state } from '../app.js';

const FIELDS = [
  { key: 'pckPath', label: '게임 .pck', existsKey: 'pckExists', missing: '파일 없음' },
  { key: 'modsDir', label: '모드 폴더', existsKey: 'modsDirExists', missing: '아직 없음' },
  { key: 'logPath', label: '게임 로그', existsKey: null },
];

export async function renderSettings(view) {
  const cfg = await api('GET', '/api/config');
  const inputs = {};
  const platform = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[cfg.platform] || cfg.platform;

  const rows = FIELDS.map((f) => {
    inputs[f.key] = h('input', { type: 'text', value: cfg[f.key] || '', 'aria-label': f.label, spellcheck: 'false' });
    const ok = f.existsKey ? cfg[f.existsKey] : true;
    const overridden = cfg.overrides?.[f.key];
    return [
      h('label', {}, f.label),
      inputs[f.key],
      h('span', { class: `state ${ok ? 'okc' : 'warn'}` }, ok ? (overridden ? '✔ 직접 지정' : '✔ 자동 탐지') : `▲ ${f.missing}`),
    ];
  });

  const logBox = h('pre', { class: 'log', hidden: true });

  view.append(...[
    h('h1', {}, '게임 경로'),
    h('p', { class: 'muted' }, `${platform}에서 Steam 설치를 찾아 자동으로 채웠습니다. 다른 위치에 설치했다면 직접 고쳐 저장하세요.`),
    cfg.problems?.length ? h('div', { class: 'problems' }, cfg.problems.map((p) => h('div', {}, p))) : null,
    h('dl', { class: 'facts' },
      h('dt', {}, '게임 버전'), h('dd', {}, cfg.gameVersion ? `v${cfg.gameVersion}` : '알 수 없음'),
      h('dt', {}, 'Steam'), h('dd', {}, cfg.steamRoot || '찾지 못함'),
      h('dt', {}, '설치 폴더'), h('dd', {}, cfg.installDir || '찾지 못함')),
    h('h2', {}, '사용할 경로'),
    h('div', { class: 'paths' }, rows.flat()),
    h('p', { class: 'controls' },
      h('button', { class: 'primary', onclick: async () => {
        try {
          await api('PUT', '/api/config', Object.fromEntries(FIELDS.map((f) => [f.key, inputs[f.key].value.trim() === (cfg.detected?.[f.key] || '') ? '' : inputs[f.key].value.trim()])));
          state.catalog = null;
          toast('경로를 저장했습니다');
          view.replaceChildren(); renderSettings(view);
        } catch (e) { toast(e.message, 'error'); }
      } }, '경로 저장'),
      h('button', { onclick: async () => {
        await api('PUT', '/api/config', { pckPath: '', modsDir: '', logPath: '' });
        state.catalog = null; toast('자동 탐지 값으로 되돌렸습니다');
        view.replaceChildren(); renderSettings(view);
      } }, '자동 탐지로 되돌리기'),
      cfg.modsDir && !cfg.modsDirExists ? h('button', { onclick: async () => {
        try { await api('POST', '/api/config/create-mods-dir'); toast('모드 폴더를 만들었습니다'); view.replaceChildren(); renderSettings(view); }
        catch (e) { toast(e.message, 'error'); }
      } }, '모드 폴더 만들기') : null),
    h('h2', {}, '게임이 모드를 읽었는지 확인'),
    h('p', { class: 'muted' }, '게임을 한 번 실행했다 끈 뒤 누르면, 마지막 실행 로그에서 모드 관련 줄만 보여줍니다.'),
    h('p', {}, h('button', { onclick: async () => {
      const { lines } = await api('GET', '/api/log');
      logBox.hidden = false;
      logBox.textContent = lines.length ? lines.join('\n') : '모드 관련 로그가 없습니다. 게임이 모드를 찾지 못했거나 아직 실행하지 않았습니다.';
    } }, '게임 로그 확인')),
    logBox,
    cfg.pckExists ? h('p', {}, h('a', { href: '#/assets' }, '에셋 둘러보기')) : null,
  ].filter(Boolean));
}
