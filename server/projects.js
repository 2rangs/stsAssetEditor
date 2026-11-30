// Mod projects on disk: projects/<id>/project.json + projects/<id>/<encoded asset id>/<uploaded files>.
import fs from 'node:fs';
import path from 'node:path';
import { assertModId } from './modbuild.js';
import { atlasPages } from './godot.js';
import { convertTo42, detectSpineVersion, listAnimations, transformSkeleton } from './spine-convert.js';
import { isPng, pngSize } from './png.js';
import { buildSpriteSkeleton } from './sprite-rig.js';
import { buildPuppetSkeleton, boneGroupFor } from './puppet-rig.js';
import { readSkeleton, loadRuntime } from './spine-runtimes.js';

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
  function setReplacement(id, assetId, files, { basedOnOriginal = false } = {}) {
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
    p.replacements[assetId] = { skel: skelOut.name, atlas: atlases[0].name, pages, convertedFrom, basedOnOriginal: !!basedOnOriginal, updatedAt: new Date().toISOString() };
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

  const rawFile = (id, assetId, name) => {
    const rep = getProject(id).replacements[assetId];
    const allowed = rep ? [rep.skel, rep.atlas, ...rep.pages] : [];
    if (!allowed.includes(name)) throw Object.assign(new Error(`파일 없음: ${name}`), { status: 404 });
    return fs.readFileSync(path.join(projDir(id), encodeAsset(assetId), name));
  };
  const atlasOf = (id, assetId) => rawFile(id, assetId, getProject(id).replacements[assetId].atlas).toString('utf8');

  // The skeleton as the game will get it: the uploaded/converted file with game-named animation copies added.
  // `game` (optional): the original asset's animations/events, see transformSkeleton.
  function mappedSkel(id, assetId, game = null) {
    const rep = getProject(id).replacements[assetId];
    const skel = rawFile(id, assetId, rep.skel);
    const map = rep.animationMap || {};
    const scale = rep.scale ?? 1;
    const effects = rep.effects || null;
    const motions = rep.motions && Object.keys(rep.motions).length ? rep.motions : null;
    const customAnimations = rep.customAnimations && Object.keys(rep.customAnimations).length ? rep.customAnimations : null;
    return Object.keys(map).length || scale !== 1 || game || effects || motions || customAnimations
      ? transformSkeleton(skel, atlasOf(id, assetId), { map, scale, game, effects, motions, customAnimations, motionBone: rep.fromImages ? 'body' : rep.fromPuppet ? 'hips' : 'root' }) : skel;
  }

  function readReplacementFile(id, assetId, name, game = null) {
    const rep = getProject(id).replacements[assetId];
    return rep && name === rep.skel ? mappedSkel(id, assetId, game) : rawFile(id, assetId, name);
  }

  // The file's own animations (dropdown choices) and the current game-name → animation map.
  function getReplacementAnimations(id, assetId) {
    const rep = getProject(id).replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    return { animations: listAnimations(rawFile(id, assetId, rep.skel), atlasOf(id, assetId)), map: rep.animationMap || {} };
  }

  function setAnimationMap(id, assetId, map) {
    const p = getProject(id);
    const rep = p.replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    const have = new Set(listAnimations(rawFile(id, assetId, rep.skel), atlasOf(id, assetId)).map((a) => a.name));
    const clean = {};
    for (const [game, mine] of Object.entries(map || {})) {
      if (!mine) continue;
      if (!have.has(mine)) throw new Error(`교체본에 "${mine}" 애니메이션이 없습니다`);
      clean[game] = mine;
    }
    rep.animationMap = clean;
    save(p);
    return clean;
  }

  // effects: { slots: { name: { bone, x, y } }, bones: { ... } } with x, y in the file's own (unscaled) units.
  function setEffectPoints(id, assetId, effects) {
    const p = getProject(id);
    const rep = p.replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    const clean = { slots: {}, bones: {} };
    for (const kind of ['slots', 'bones']) {
      for (const [name, pt] of Object.entries(effects?.[kind] || {})) {
        if (!pt) continue;
        const x = Number(pt.x), y = Number(pt.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`이펙트 위치 ${name}의 좌표가 숫자가 아닙니다`);
        clean[kind][name] = { bone: String(pt.bone), x, y };
      }
    }
    // Validates bone names against the file (throws with the missing name).
    transformSkeleton(rawFile(id, assetId, rep.skel), atlasOf(id, assetId), { effects: clean });
    rep.effects = clean;
    save(p);
    return clean;
  }

  // Finished pictures (PNG) → a sprite skeleton with procedural motions for every game animation.
  // assign: { gameAnimation: imageName } picks a picture per motion; the rest use the idle picture.
  function createFromImages(id, assetId, images, assign = {}, game = null) {
    const errors = [];
    const clean = images.map((im, i) => ({ ...im, name: (String(im.name).replace(/[^\w.\-가-힣]+/g, '_').replace(/^\.+/, '') || `image${i}`).replace(/(\.png)?$/i, '.png') }));
    for (const im of clean) if (!isPng(im.data)) errors.push(`${im.name} 은 PNG 이미지여야 합니다`);
    if (!clean.length) errors.push('캐릭터 그림이 하나 이상 필요합니다');
    if (errors.length) return { ok: false, errors };
    const renamed = Object.fromEntries(Object.entries(assign || {}).map(([g, n]) => [g, clean[images.findIndex((im) => im.name === n)]?.name]).filter(([, n]) => n));
    const { skel, atlasText } = buildSpriteSkeleton({ images: clean.map((im) => ({ name: im.name, ...pngSize(im.data) })), assign: renamed, game });
    const r = setReplacement(id, assetId, [{ name: 'sprite.skel', data: skel }, { name: 'sprite.atlas', data: Buffer.from(atlasText) }, ...clean]);
    if (!r.ok) return r;
    const p = getProject(id);
    Object.assign(p.replacements[assetId], { fromImages: true, imageAssign: renamed });
    save(p);
    return { ...r, replacement: p.replacements[assetId] };
  }

  // Swap one atlas page image (e.g. after editing a part in the parts map); every other setting stays.
  function replacePage(id, assetId, name, png) {
    const p = getProject(id);
    const rep = p.replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    if (!rep.pages.includes(name)) throw new Error(`교체본에 "${name}" 페이지가 없습니다`);
    if (!isPng(png)) throw new Error(`${name} 은 PNG 이미지여야 합니다`);
    fs.writeFileSync(path.join(projDir(id), encodeAsset(assetId), name), png);
    rep.updatedAt = new Date().toISOString();
    save(p);
    return rep;
  }

  // points: [[x, y], ...] in the file's own (unscaled) units relative to the start, or null to remove.
  function setMotionPath(id, assetId, animation, points) {
    const p = getProject(id);
    const rep = p.replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    rep.motions = { ...(rep.motions || {}) };
    if (!points) delete rep.motions[animation];
    else {
      const clean = points.slice(0, 32).map(([x, y]) => [Number(x), Number(y)]);
      if (clean.length < 2 || clean.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) throw new Error('궤적 좌표가 올바르지 않습니다');
      rep.motions[animation] = clean;
    }
    save(p);
    return rep.motions;
  }

  // Keyframes for one game animation (written by Claude), or null to go back to the file's own animation.
  function setCustomAnimation(id, assetId, animation, spec) {
    const p = getProject(id);
    const rep = p.replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    rep.customAnimations = { ...(rep.customAnimations || {}) };
    if (!spec) delete rep.customAnimations[animation];
    else rep.customAnimations[animation] = { description: String(spec.description || ''), summary: String(spec.summary || ''), keys: spec.keys || [] };
    save(p);
    return rep.customAnimations;
  }

  // Setup-pose bones of the uploaded file in world space (unscaled), plus each animation's own duration.
  function boneInfo(id, assetId) {
    const rep = getProject(id).replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    const S = loadRuntime('4.2');
    const data = readSkeleton('4.2', rawFile(id, assetId, rep.skel), atlasOf(id, assetId));
    const sk = new S.Skeleton(data); sk.setToSetupPose(); sk.updateWorldTransform(S.Physics.update);
    return {
      bones: sk.bones.map((b) => ({ name: b.data.name, parent: b.parent?.data.name ?? null, x: b.worldX, y: b.worldY, rotation: b.getWorldRotationX(), length: b.data.length })),
      animations: data.animations.map((a) => ({ name: a.name, duration: a.duration })),
    };
  }

  // One picture + joints (+ coverage mask) → a puppet-warp replacement.
  function createFromPuppet(id, assetId, image, joints, mask, game = null, facing = 'right') {
    if (!isPng(image?.data)) return { ok: false, errors: ['그림은 PNG여야 합니다'] };
    const name = (String(image.name).replace(/[^\w.\-가-힣]+/g, '_').replace(/^\.+/, '') || 'character').replace(/(\.png)?$/i, '.png');
    const { skel, atlasText } = buildPuppetSkeleton({ image: { name, ...pngSize(image.data) }, joints, mask, game });
    const r = setReplacement(id, assetId, [{ name: 'puppet.skel', data: skel }, { name: 'puppet.atlas', data: Buffer.from(atlasText) }, { name, data: image.data }]);
    if (!r.ok) return r;
    const p = getProject(id);
    Object.assign(p.replacements[assetId], { fromPuppet: true, joints, facing });
    save(p);
    return { ...r, replacement: p.replacements[assetId] };
  }

  // Layers (e.g. from a See-through PSD), already packed into atlas pages by the browser → layered puppet.
  // Layer names become slot/region names (sanitized); unnamed bone groups come from the names.
  function createFromLayers(id, assetId, { canvas, pages, parts, joints, facing = 'right' }, game = null) {
    const errors = [];
    const cleanName = (n, i) => (String(n).replace(/[^\w\-가-힣]+/g, '_').replace(/^_+|_+$/g, '') || `layer${i}`);
    const pageFiles = (pages || []).map((pg, i) => ({ name: `${cleanName(String(pg.name).replace(/\.png$/i, ''), i)}.png`, data: pg.data }));
    pageFiles.forEach((pg) => { if (!isPng(pg.data)) errors.push(`${pg.name} 은 PNG여야 합니다`); });
    if (!parts?.length) errors.push('레이어가 없습니다');
    if (errors.length) return { ok: false, errors };
    const pageName = new Map((pages || []).map((pg, i) => [pg.name, pageFiles[i].name]));
    const used = new Set();
    const cleanParts = parts.map((p, i) => {
      let n = cleanName(p.name, i); while (used.has(n)) n += '_'; used.add(n);
      return { ...p, name: n, page: pageName.get(p.page) ?? p.page, bones: p.bones ?? boneGroupFor(p.name) };
    });
    const { skel, atlasText } = buildPuppetSkeleton({
      image: { name: 'layers.png', width: canvas.width, height: canvas.height }, joints,
      parts: cleanParts, pages: pageFiles.map((pg) => ({ name: pg.name, ...pngSize(pg.data) })), game,
    });
    const r = setReplacement(id, assetId, [{ name: 'puppet.skel', data: skel }, { name: 'puppet.atlas', data: Buffer.from(atlasText) }, ...pageFiles]);
    if (!r.ok) return r;
    const p = getProject(id);
    Object.assign(p.replacements[assetId], { fromPuppet: true, fromLayers: true, joints, facing });
    save(p);
    return { ...r, replacement: p.replacements[assetId] };
  }

  const SCALE_MIN = 0.01, SCALE_MAX = 100;
  function setScale(id, assetId, scale) {
    const p = getProject(id);
    const rep = p.replacements[assetId];
    if (!rep) throw Object.assign(new Error(`교체본 없음: ${assetId}`), { status: 404 });
    const v = Number(scale);
    if (!(v >= SCALE_MIN && v <= SCALE_MAX)) throw new Error(`배율은 ${SCALE_MIN}~${SCALE_MAX} 사이여야 합니다`);
    rep.scale = v;
    save(p);
    return v;
  }

  // For the mod build: {skel (mapped), atlasText, pages: Buffer[] in atlas order}.
  function loadReplacement(id, assetId, game = null) {
    const rep = getProject(id).replacements[assetId];
    if (!rep) throw new Error(`교체본 없음: ${assetId}`);
    return {
      skel: mappedSkel(id, assetId, game),
      atlasText: atlasOf(id, assetId),
      pages: rep.pages.map((pg) => rawFile(id, assetId, pg)),
    };
  }

  return { getProject, listProjects, createProject, updateProject, setReplacement, removeReplacement, readReplacementFile, loadReplacement, getReplacementAnimations, setAnimationMap, setScale, setEffectPoints, replacePage, createFromImages, setMotionPath, setCustomAnimation, boneInfo, createFromPuppet, createFromLayers };
}
