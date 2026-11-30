// Mod projects on disk: projects/<id>/project.json + projects/<id>/<encoded asset id>/<uploaded files>.
import fs from 'node:fs';
import path from 'node:path';
import { assertModId } from './modbuild.js';
import { atlasPages } from './godot.js';
import { convertTo42, detectSpineVersion } from './spine-convert.js';
import { isPng } from './png.js';

const SAFE_NAME = /^[^/\\]+$/;
const encodeAsset = (assetId) => encodeURIComponent(assetId);

export function createProjectStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const projDir = (id) => { assertModId(id); return path.join(dir, id); };
  const projFile = (id) => path.join(projDir(id), 'project.json');
  const save = (p) => fs.writeFileSync(projFile(p.id), JSON.stringify(p, null, 2));

  function getProject(id) {
    const f = projFile(id);
    if (!fs.existsSync(f)) throw Object.assign(new Error(`프로젝트 없음: ${id}`), { status: 404 });
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  }

  function listProjects() {
    return fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'project.json'))).sort().map(getProject);
  }

  function createProject({ id, name, author, version, description }) {
    assertModId(id);
    if (fs.existsSync(projFile(id))) throw new Error(`이미 있는 프로젝트입니다: ${id}`);
    fs.mkdirSync(projDir(id), { recursive: true });
    const p = { id, name: name || id, author: author || '', version: version || '0.1.0', description: description || '', replacements: {} };
    save(p);
    return p;
  }

  function updateProject(id, fields) {
    const p = getProject(id);
    for (const k of ['name', 'author', 'version', 'description']) if (typeof fields[k] === 'string') p[k] = fields[k];
    save(p);
    return p;
  }

  // files: Array<{name, data: Buffer}>. Validates before writing anything.
  function setReplacement(id, assetId, files) {
    const p = getProject(id);
    const errors = [];
    if (files.some((f) => !SAFE_NAME.test(f.name) || f.name.startsWith('.'))) errors.push('파일 이름에 경로 문자를 쓸 수 없습니다');
    // Skeleton: a binary .skel, or a Spine JSON export (.json with a "skeleton" header).
    const isJsonSkeleton = (f) => f.name.toLowerCase().endsWith('.json') && f.data[0] === 0x7b && /"skeleton"\s*:/.test(f.data.subarray(0, 512).toString('utf8'));
    const skels = files.filter((f) => f.name.toLowerCase().endsWith('.skel') || isJsonSkeleton(f));
    const atlases = files.filter((f) => f.name.toLowerCase().endsWith('.atlas'));
    const pngs = new Map(files.filter((f) => f.name.toLowerCase().endsWith('.png')).map((f) => [f.name, f.data]));
    if (skels.length !== 1) errors.push(`스켈레톤 파일(.skel 또는 Spine .json)이 정확히 1개 필요합니다 (받은 개수: ${skels.length})`);
    if (atlases.length !== 1) errors.push(`.atlas 파일이 정확히 1개 필요합니다 (받은 개수: ${atlases.length})`);
    let pages = [];
    if (atlases.length === 1) {
      pages = atlasPages(atlases[0].data.toString('utf8'));
      if (!pages.length) errors.push('atlas에서 페이지를 찾지 못했습니다');
      const missing = pages.filter((pg) => !pngs.has(pg));
      if (missing.length) errors.push(`atlas가 참조하는 이미지가 없습니다: ${missing.join(', ')}`);
      for (const pg of pages) if (pngs.has(pg) && !isPng(pngs.get(pg))) errors.push(`${pg} 가 PNG가 아닙니다`);
    }
    let skelOut = null, convertedFrom = null;
    if (skels.length === 1 && atlases.length === 1 && !errors.length) {
      const src = skels[0];
      const version = detectSpineVersion(src.data);
      const isBinary42 = version === '4.2' && src.data[0] !== 0x7b;
      if (isBinary42) skelOut = { name: src.name, data: src.data };
      else {
        try {
          skelOut = { name: src.name.replace(/\.(skel|json)$/i, '') + '.skel', data: convertTo42(src.data, atlases[0].data.toString('utf8')) };
          convertedFrom = src.data[0] === 0x7b ? `${version} JSON` : version;
        } catch (e) {
          errors.push(/지원하지 않습니다/.test(e.message) ? e.message : `${version} 파일을 4.2로 변환하지 못했습니다: ${e.message}`);
        }
      }
    }
    if (errors.length) return { ok: false, errors };

    const d = path.join(projDir(id), encodeAsset(assetId));
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, skelOut.name), skelOut.data);
    fs.writeFileSync(path.join(d, atlases[0].name), atlases[0].data);
    for (const pg of pages) fs.writeFileSync(path.join(d, pg), pngs.get(pg));
    p.replacements[assetId] = { skel: skelOut.name, atlas: atlases[0].name, pages, convertedFrom, updatedAt: new Date().toISOString() };
    save(p);
    return { ok: true, errors: [], convertedFrom, replacement: p.replacements[assetId] };
  }

  function removeReplacement(id, assetId) {
    const p = getProject(id);
    delete p.replacements[assetId];
    fs.rmSync(path.join(projDir(id), encodeAsset(assetId)), { recursive: true, force: true });
    save(p);
    return p;
  }

  function readReplacementFile(id, assetId, name) {
    const rep = getProject(id).replacements[assetId];
    const allowed = rep ? [rep.skel, rep.atlas, ...rep.pages] : [];
    if (!allowed.includes(name)) throw Object.assign(new Error(`파일 없음: ${name}`), { status: 404 });
    return fs.readFileSync(path.join(projDir(id), encodeAsset(assetId), name));
  }

  // For the mod build: {skel, atlasText, pages: Buffer[] in atlas order}.
  function loadReplacement(id, assetId) {
    const rep = getProject(id).replacements[assetId];
    if (!rep) throw new Error(`교체본 없음: ${assetId}`);
    return {
      skel: readReplacementFile(id, assetId, rep.skel),
      atlasText: readReplacementFile(id, assetId, rep.atlas).toString('utf8'),
      pages: rep.pages.map((pg) => readReplacementFile(id, assetId, pg)),
    };
  }

  return { getProject, listProjects, createProject, updateProject, setReplacement, removeReplacement, readReplacementFile, loadReplacement };
}
