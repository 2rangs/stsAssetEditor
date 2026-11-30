// Milestone-1 smoke test. Usage: node scripts/smoke.js a|b|clean|log
//  a: Ironclad page 1 → solid magenta (texture override check)
//  b: Ironclad original skel+atlas+pages re-packed through the full pipeline (skeleton override check)
// Mods are installed into every candidate mods folder with a distinct id, so the game log shows which folder is read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPck, readPckFile } from '../server/pck.js';
import { buildCatalog, resolveImported, readAtlasText } from '../server/catalog.js';
import { buildModPck, buildPageFiles, installMod, uninstallMod } from '../server/modbuild.js';
import { ctexToPng } from '../server/ctex.js';
import { solidPng, pngSize } from '../server/png.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const install = path.join(os.homedir(), 'Library/Application Support/Steam/steamapps/common/Slay the Spire 2');
const res = path.join(install, 'SlayTheSpire2.app/Contents/Resources');
const pckPath = path.join(res, 'Slay the Spire 2.pck');
const logPath = path.join(os.homedir(), 'Library/Application Support/SlayTheSpire2/logs/godot.log');
const CANDIDATES = {
  macos: path.join(install, 'SlayTheSpire2.app/Contents/MacOS/mods'),
  resources: path.join(res, 'mods'),
  data: path.join(res, 'data_sts2_macos_arm64/mods'),
  install: path.join(install, 'mods'),
};
const cacheDir = path.join(root, 'cache');

async function ironclad() {
  const pck = await openPck(pckPath);
  const asset = (await buildCatalog(pck, cacheDir)).find((a) => a.id === 'animations/characters/ironclad/ironclad_skel_data.tres');
  return { pck, asset };
}

async function build(variant) {
  const { pck, asset } = await ironclad();
  let items;
  if (variant === 'a') {
    const orig = await ctexToPng(await readPckFile(pck, await resolveImported(pck, asset.pages[0])), cacheDir);
    const { width, height } = pngSize(orig);
    items = [{ files: await buildPageFiles(pck, asset, [solidPng(width, height, [255, 0, 255, 255])]) }];
  } else {
    const skel = await readPckFile(pck, await resolveImported(pck, asset.skelPath));
    const atlasText = await readAtlasText(pck, asset.atlasPath);
    const pages = [];
    for (const p of asset.pages) pages.push(await ctexToPng(await readPckFile(pck, await resolveImported(pck, p)), cacheDir));
    items = [{ asset, repl: { skel, atlasText, pages } }];
  }
  for (const [where, modsDir] of Object.entries(CANDIDATES)) {
    const id = `sts2studio_smoke_${variant}_${where}`;
    const out = path.join(root, 'cache/smoke', id);
    const r = await buildModPck(pck, { id, name: `Smoke ${variant} (${where})`, author: 'sts2-mod-studio', version: '0.0.1', description: 'smoke test' }, items, out);
    fs.mkdirSync(modsDir, { recursive: true });
    const dest = await installMod(out, modsDir, id);
    console.log(`installed ${id} (${r.fileCount} files) → ${dest}`);
  }
  console.log('\n게임을 실행해 아이언클래드로 전투에 들어간 뒤 종료하고 `node scripts/smoke.js log` 를 실행하세요.');
}

async function clean() {
  for (const [where, modsDir] of Object.entries(CANDIDATES)) {
    for (const v of ['a', 'b']) {
      if (await uninstallMod(modsDir, `sts2studio_smoke_${v}_${where}`)) console.log(`removed ${v}/${where}`);
    }
    if (fs.existsSync(modsDir) && fs.readdirSync(modsDir).length === 0) fs.rmdirSync(modsDir);
  }
}

function log() {
  const lines = fs.readFileSync(logPath, 'utf8').split('\n');
  for (const l of lines) if (/mod|pck|manifest|error|ironclad/i.test(l)) console.log(l);
}

const cmd = process.argv[2];
if (cmd === 'a' || cmd === 'b') { await clean(); await build(cmd); }
else if (cmd === 'clean') await clean();
else if (cmd === 'log') log();
else console.log('usage: node scripts/smoke.js a|b|clean|log');
