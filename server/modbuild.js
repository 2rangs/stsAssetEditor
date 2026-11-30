// Turn replacements into PCK files, write manifest + pck, install/uninstall into the mods folder.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readPckFile, writePck } from './pck.js';
import { resolveImported } from './catalog.js';
import { parseSpatlas, encodeSpatlas, renameAtlasPages, atlasPages } from './godot.js';
import { pngToCtex } from './ctex.js';

export const MARKER = '.sts2-mod-studio';
export const MIN_GAME_VERSION = '0.111.1';
const ID_RE = /^[a-z0-9_]+$/;

export function assertModId(id) {
  if (!ID_RE.test(id || '')) throw new Error(`모드 ID는 영문 소문자/숫자/_ 만 쓸 수 있습니다: ${id}`);
}

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

// Replacements are written to asset-private res paths, and only the asset's own *_skel_data.tres is
// overridden to point at them. Original skeletons/atlases/pages are never overwritten, because the game
// shares them between assets (e.g. combat and merchant Ironclad use the same .skel).
export const MOD_SUFFIX = '__sts2ms';

const importFile = (importer, type, remap, extra = '') =>
  Buffer.from(`[remap]\n\nimporter="${importer}"\ntype="${type}"\npath="res://${remap}"\n${extra}`, 'utf8');
const remapPath = (resPath, ext) => `.godot/imported/${path.posix.basename(resPath)}-${md5(`res://${resPath}`)}.${ext}`;

export function privatePaths(asset, pageCount) {
  const base = `${asset.folder}/${path.posix.basename(asset.id, '_skel_data.tres')}${MOD_SUFFIX}`;
  const pageName = (i) => `${path.posix.basename(base)}${i ? `_${i + 1}` : ''}.png`;
  return {
    skel: `${base}.skel`,
    atlas: `${base}.atlas`,
    pages: Array.from({ length: pageCount }, (_, i) => `${asset.folder}/${pageName(i)}`),
  };
}

function repointTres(text, from, to) {
  return text.replace(/^\[ext_resource ([^\]]*)\]/gm, (line, attrs) => {
    const m = attrs.match(/path="res:\/\/([^"]*)"/);
    if (!m || !(m[1] in from)) return line;
    const target = to[from[m[1]]];
    return `[ext_resource ${attrs.replace(/\s*uid="[^"]*"/, '').replace(m[0], `path="res://${target}"`)}]`;
  });
}

export async function buildReplacementFiles(pck, asset, repl) {
  const pageCount = atlasPages(repl.atlasText).length;
  if (pageCount !== repl.pages.length) {
    throw new Error(`atlas 페이지 ${pageCount}개인데 이미지가 ${repl.pages.length}개입니다`);
  }
  const target = privatePaths(asset, pageCount);
  const ownPaths = [target.skel, target.atlas, ...target.pages].flatMap((p) => [p, `${p}.import`]);
  const clash = ownPaths.find((p) => pck.entries.has(p));
  if (clash) throw new Error(`게임에 이미 있는 파일과 이름이 겹칩니다: ${clash}`);

  const origSpatlas = parseSpatlas(await readPckFile(pck, await resolveImported(pck, asset.atlasPath)));
  const templateCtex = await readPckFile(pck, await resolveImported(pck, asset.pages[0])).catch(() => undefined);
  const tres = (await readPckFile(pck, asset.id)).toString('utf8');

  const files = [];
  const add = (p, data) => files.push({ path: p, data });
  add(asset.id, Buffer.from(repointTres(tres, { [asset.skelPath]: 'skel', [asset.atlasPath]: 'atlas' }, target), 'utf8'));

  const skelRemap = remapPath(target.skel, 'spskel');
  add(`${target.skel}.import`, importFile('spine.skel', 'SpineSkeletonFileResource', skelRemap));
  add(skelRemap, repl.skel);

  const atlasRemap = remapPath(target.atlas, 'spatlas');
  add(`${target.atlas}.import`, importFile('spine.atlas', 'SpineAtlasResource', atlasRemap));
  add(atlasRemap, encodeSpatlas({
    ...origSpatlas,
    atlas_data: renameAtlasPages(repl.atlasText, target.pages.map((p) => path.posix.basename(p))),
    source_path: `res://${target.atlas}`,
  }));

  target.pages.forEach((pageRes, i) => {
    const ctexRemap = remapPath(pageRes, 'ctex');
    add(`${pageRes}.import`, importFile('texture', 'CompressedTexture2D', ctexRemap, 'metadata={\n"vram_texture": false\n}\n'));
    add(ctexRemap, pngToCtex(repl.pages[i], templateCtex));
  });
  return files;
}

export function makeManifest({ id, name, author, version, description }) {
  return {
    id, name, author, description: description ?? '', version,
    has_pck: true, has_dll: false, dependencies: [], affects_gameplay: false, min_game_version: MIN_GAME_VERSION,
  };
}

// items: Array<{asset, repl} | {files}> — `files` lets callers pass prebuilt PCK entries.
export async function buildModPck(pck, meta, items, outDir) {
  assertModId(meta.id);
  const byPath = new Map();
  for (const item of items) {
    const files = item.files ?? (await buildReplacementFiles(pck, item.asset, item.repl));
    for (const f of files) byPath.set(f.path, f);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'manifest.json');
  const pckPath = path.join(outDir, `${meta.id}.pck`);
  fs.writeFileSync(manifestPath, JSON.stringify(makeManifest(meta), null, 2));
  await writePck(pckPath, [...byPath.values()], pck.version);
  return { manifestPath, pckPath, fileCount: byPath.size };
}

export async function installMod(buildDir, modsDir, id) {
  assertModId(id);
  const dest = path.join(modsDir, id);
  if (fs.existsSync(dest) && !fs.existsSync(path.join(dest, MARKER))) {
    throw new Error(`${dest} 는 이 도구가 만든 모드가 아닙니다. 덮어쓰지 않습니다.`);
  }
  fs.mkdirSync(dest, { recursive: true });
  fs.copyFileSync(path.join(buildDir, 'manifest.json'), path.join(dest, 'manifest.json'));
  fs.copyFileSync(path.join(buildDir, `${id}.pck`), path.join(dest, `${id}.pck`));
  fs.writeFileSync(path.join(dest, MARKER), `${new Date().toISOString()}\n`);
  return dest;
}

export async function uninstallMod(modsDir, id) {
  assertModId(id);
  const dest = path.join(modsDir, id);
  if (!fs.existsSync(dest)) return false;
  if (!fs.existsSync(path.join(dest, MARKER))) throw new Error(`${dest} 는 이 도구가 만든 모드가 아닙니다. 지우지 않습니다.`);
  fs.rmSync(dest, { recursive: true });
  return true;
}
