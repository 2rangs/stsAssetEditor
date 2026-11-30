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

// Target page names for a replacement with `count` pages: original names first, then <atlasBase>_<n>.png.
export function targetPageNames(asset, count) {
  const base = path.posix.basename(asset.atlasPath, '.atlas');
  return Array.from({ length: count }, (_, i) =>
    i < asset.pages.length ? path.posix.basename(asset.pages[i]) : `${base}_${i + 1}.png`);
}

// Page textures only (pages[i] goes to the i-th target page name).
export async function buildPageFiles(pck, asset, pages) {
  const names = targetPageNames(asset, pages.length);
  const dir = path.posix.dirname(asset.atlasPath);
  const files = [];
  let templateImport = null;
  for (let i = 0; i < pages.length; i++) {
    const resPath = `${dir}/${names[i]}`;
    if (i < asset.pages.length) {
      const remap = await resolveImported(pck, asset.pages[i]);
      const original = await readPckFile(pck, remap);
      files.push({ path: remap, data: pngToCtex(pages[i], original) });
    } else {
      templateImport ??= (await readPckFile(pck, `${asset.pages[0]}.import`)).toString('utf8');
      const remap = `.godot/imported/${names[i]}-${md5(`res://${resPath}`)}.ctex`;
      const importText = templateImport
        .split('\n')
        .filter((l) => !/^uid=/.test(l) && !/^path\.[a-z0-9_]+=/.test(l))
        .map((l) => (/^path=/.test(l) ? `path="res://${remap}"` : l))
        .join('\n');
      files.push({ path: `${resPath}.import`, data: Buffer.from(importText, 'utf8') });
      files.push({ path: remap, data: pngToCtex(pages[i]) });
    }
  }
  return files;
}

export async function buildReplacementFiles(pck, asset, repl) {
  const pageCount = atlasPages(repl.atlasText).length;
  if (pageCount !== repl.pages.length) {
    throw new Error(`atlas 페이지 ${pageCount}개인데 이미지가 ${repl.pages.length}개입니다`);
  }
  const skelRemap = await resolveImported(pck, asset.skelPath);
  const atlasRemap = await resolveImported(pck, asset.atlasPath);
  const spatlas = parseSpatlas(await readPckFile(pck, atlasRemap));
  spatlas.atlas_data = renameAtlasPages(repl.atlasText, targetPageNames(asset, pageCount));
  return [
    { path: skelRemap, data: repl.skel },
    { path: atlasRemap, data: encodeSpatlas(spatlas) },
    ...(await buildPageFiles(pck, asset, repl.pages)),
  ];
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
