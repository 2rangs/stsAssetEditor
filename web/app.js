import { renderSettings } from './views/settings.js';
import { renderBrowser } from './views/browser.js';
import { renderEditor } from './views/editor.js';
import { renderMod } from './views/mod.js';

export async function api(method, url, body) {
  const res = await fetch(url, { method, headers: method === 'GET' ? {} : { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error(data?.error || `요청 실패 (${res.status})`);
  return data;
}

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}

export function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}`, role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 7000 : 3500);
}

// Shared state
export const state = {
  catalog: null,
  project: null, // current project object
  async loadCatalog(force) {
    if (!this.catalog || force) this.catalog = await api('GET', '/api/assets');
    return this.catalog;
  },
  async loadProject() {
    const id = localStorage.getItem('project');
    this.project = id ? await api('GET', `/api/projects/${id}`).catch(() => null) : null;
    return this.project;
  },
};

let cleanup = null;
export function onLeave(fn) { cleanup = fn; }

async function renderProjectPicker() {
  const box = document.getElementById('project-picker');
  const projects = await api('GET', '/api/projects').catch(() => []);
  const current = state.project?.id;
  const sel = h('select', { 'aria-label': '작업 중인 모드 프로젝트', onchange: async (e) => {
    if (e.target.value === '__new') return createProjectFlow();
    localStorage.setItem('project', e.target.value);
    await state.loadProject(); route();
  } },
  h('option', { value: '', disabled: true, selected: !current }, '모드 프로젝트 선택'),
  projects.map((p) => h('option', { value: p.id, selected: p.id === current }, `${p.name} (${Object.keys(p.replacements).length})`)),
  h('option', { value: '__new' }, '+ 새 모드 프로젝트'));
  box.replaceChildren(h('span', {}, '모드'), sel);
}

export async function createProjectFlow() {
  const id = prompt('모드 ID (영문 소문자, 숫자, _ 만)', 'my_sprite_mod');
  if (!id) return renderProjectPicker();
  const name = prompt('모드 이름', id) || id;
  try {
    await api('POST', '/api/projects', { id, name });
    localStorage.setItem('project', id);
    await state.loadProject();
    toast(`모드 프로젝트 "${name}"을 만들었습니다`);
  } catch (e) { toast(e.message, 'error'); }
  await renderProjectPicker();
  route();
}

async function route() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const view = document.getElementById('view');
  const hash = location.hash || '#/assets';
  const [, page, ...rest] = hash.split('/');
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page || (page === 'asset' && a.dataset.nav === 'assets')));
  view.replaceChildren();
  try {
    if (page === 'settings') await renderSettings(view);
    else if (page === 'asset') await renderEditor(view, decodeURIComponent(rest.join('/')));
    else if (page === 'mod') await renderMod(view);
    else await renderBrowser(view);
  } catch (e) {
    view.replaceChildren(h('h1', {}, '불러오지 못했습니다'), h('p', { class: 'err' }, e.message),
      h('p', {}, h('a', { href: '#/settings' }, '설정에서 게임 경로 확인하기')));
  }
}

window.addEventListener('hashchange', route);
await state.loadProject();
await renderProjectPicker();
const cfg = await api('GET', '/api/config').catch(() => null);
if (cfg && !cfg.pckExists && !location.hash) location.hash = '#/settings';
route();
export { renderProjectPicker };
