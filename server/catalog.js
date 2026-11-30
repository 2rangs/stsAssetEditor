// Catalog of replaceable Spine assets in the game PCK (one per *_skel_data.tres).
import fs from 'node:fs';
import path from 'node:path';
import { readPckFile } from './pck.js';
import { parseImport, parseTresExtResources, parseSpatlas, atlasPages } from './godot.js';

export const CATEGORIES = ['characters', 'character_select', 'rest_site', 'merchant', 'monsters'];
const TRES_RE = new RegExp(`^animations/(${CATEGORIES.join('|')})/.+_skel_data\\.tres$`);
const CATALOG_VERSION = 1;

export async function resolveImported(pck, resPath) {
  const text = (await readPckFile(pck, `${resPath}.import`)).toString('utf8');
  return parseImport(text).remapPath;
}

export async function readAtlasText(pck, atlasPath) {
  return parseSpatlas(await readPckFile(pck, await resolveImported(pck, atlasPath))).atlas_data;
}

export async function buildCatalog(pck, cacheDir) {
  const st = fs.statSync(pck.path);
  const key = `${CATALOG_VERSION}:${st.size}:${st.mtimeMs}`;
  const cacheFile = cacheDir && path.join(cacheDir, 'catalog.json');
  if (cacheFile && fs.existsSync(cacheFile)) {
    const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (cached.key === key) return cached.assets;
  }

  const assets = [];
  for (const id of [...pck.entries.keys()].filter((p) => TRES_RE.test(p)).sort()) {
    const ext = parseTresExtResources((await readPckFile(pck, id)).toString('utf8'));
    const skelPath = ext.find((e) => e.path.endsWith('.skel'))?.path;
    const atlasPath = ext.find((e) => e.path.endsWith('.atlas'))?.path;
    if (!skelPath || !atlasPath) continue;
    const atlasDir = path.posix.dirname(atlasPath);
    const pages = atlasPages(await readAtlasText(pck, atlasPath)).map((p) => `${atlasDir}/${p}`);
    assets.push({
      id,
      category: id.split('/')[1],
      folder: path.posix.dirname(id),
      name: path.posix.basename(skelPath, '.skel'),
      skelPath,
      atlasPath,
      pages,
      scenes: [],
    });
  }

  // Scenes that use each asset (they bind bones/slots by name).
  const scenes = [...pck.entries.keys()].filter((p) => p.startsWith('scenes/') && p.endsWith('.tscn'));
  for (const s of scenes) {
    const text = (await readPckFile(pck, s)).toString('utf8');
    for (const a of assets) if (text.includes(`res://${a.id}"`)) a.scenes.push(s);
  }

  if (cacheFile) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ key, assets }));
  }
  return assets;
}
