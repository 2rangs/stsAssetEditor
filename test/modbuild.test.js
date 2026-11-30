import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openPck, readPckFile } from '../server/pck.js';
import { buildCatalog, resolveImported } from '../server/catalog.js';
import { parseSpatlas, atlasPages, parseImport } from '../server/godot.js';
import { parseCtex } from '../server/ctex.js';
import { solidPng } from '../server/png.js';
import { buildReplacementFiles, buildModPck, makeManifest, installMod, uninstallMod, MARKER } from '../server/modbuild.js';

const real = process.env.STS2_PCK;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mod-'));
let ctx;
async function iron() {
  if (ctx) return ctx;
  const pck = await openPck(real);
  const cat = await buildCatalog(pck, tmp());
  const asset = cat.find((a) => a.id === 'animations/characters/ironclad/ironclad_skel_data.tres');
  const skel = await readPckFile(pck, await resolveImported(pck, asset.skelPath));
  const atlasText = parseSpatlas(await readPckFile(pck, await resolveImported(pck, asset.atlasPath))).atlas_data;
  ctx = { pck, asset, skel, atlasText };
  return ctx;
}
const pages = (n) => Array.from({ length: n }, (_, i) => solidPng(4 + i, 4, [255, 0, 255, 255]));
const newAtlas = (n) => Array.from({ length: n }, (_, i) => `p${i}.png\nsize:4,4\nfilter:Linear,Linear\nr${i}\nbounds:0,0,4,4\n`).join('\n');

test('same page count', { skip: !real }, async () => {
  const { pck, asset, skel } = await iron();
  const files = await buildReplacementFiles(pck, asset, { skel, atlasText: newAtlas(4), pages: pages(4) });
  assert.equal(files.length, 2 + 4);
  assert.ok(files.every((f) => f.path.startsWith('.godot/imported/')));
  const atlasOut = files.find((f) => f.path.endsWith('.spatlas'));
  assert.equal(atlasOut.path, await resolveImported(pck, asset.atlasPath));
  assert.deepEqual(atlasPages(parseSpatlas(atlasOut.data).atlas_data), ['ironclad.png', 'ironclad_2.png', 'ironclad_3.png', 'ironclad_4.png']);
  const p1 = files.find((f) => f.path.includes('/ironclad_2.png-'));
  assert.equal(parseCtex(p1.data).dataFormat, 1);
  assert.equal(parseCtex(p1.data).origWidth, 5);
});

test('extra and fewer pages', { skip: !real }, async () => {
  const { pck, asset, skel } = await iron();
  const five = await buildReplacementFiles(pck, asset, { skel, atlasText: newAtlas(5), pages: pages(5) });
  const imp = five.find((f) => f.path === 'animations/characters/ironclad/ironclad_5.png.import');
  assert.ok(imp);
  const remap = parseImport(imp.data.toString()).remapPath;
  assert.match(remap, /^\.godot\/imported\/ironclad_5\.png-[0-9a-f]{32}\.ctex$/);
  assert.ok(five.some((f) => f.path === remap));
  assert.doesNotMatch(imp.data.toString(), /^uid=/m);
  const two = await buildReplacementFiles(pck, asset, { skel, atlasText: newAtlas(2), pages: pages(2) });
  assert.equal(two.filter((f) => f.path.endsWith('.ctex')).length, 2);
});

test('page count must match atlas', { skip: !real }, async () => {
  const { pck, asset, skel } = await iron();
  await assert.rejects(buildReplacementFiles(pck, asset, { skel, atlasText: newAtlas(3), pages: pages(2) }), /페이지/);
});

test('manifest shape', () => {
  assert.deepEqual(makeManifest({ id: 'my_mod', name: 'My Mod', author: 'me', version: '1.0.0', description: 'd' }), {
    id: 'my_mod', name: 'My Mod', author: 'me', description: 'd', version: '1.0.0',
    has_pck: true, has_dll: false, dependencies: [], affects_gameplay: false, min_game_version: '0.111.1',
  });
});

test('build, install, uninstall', { skip: !real }, async () => {
  const { pck, asset, skel } = await iron();
  const out = tmp(), mods = tmp();
  const r = await buildModPck(pck, { id: 'tmod', name: 'T', author: 'a', version: '0.0.1', description: '' },
    [{ asset, repl: { skel, atlasText: newAtlas(4), pages: pages(4) } }], out);
  assert.equal(r.fileCount, 6);
  assert.ok(fs.existsSync(path.join(out, 'tmod.pck')));
  const back = await openPck(r.pckPath);
  assert.equal(back.entries.size, 6);
  await installMod(out, mods, 'tmod');
  for (const f of ['manifest.json', 'tmod.pck', MARKER]) assert.ok(fs.existsSync(path.join(mods, 'tmod', f)), f);
  await uninstallMod(mods, 'tmod');
  assert.ok(!fs.existsSync(path.join(mods, 'tmod')));
});

test('uninstall requires marker', async () => {
  const mods = tmp();
  fs.mkdirSync(path.join(mods, 'other'));
  fs.writeFileSync(path.join(mods, 'other', 'manifest.json'), '{}');
  await assert.rejects(uninstallMod(mods, 'other'), /만든 모드가 아닙니다/);
  assert.ok(fs.existsSync(path.join(mods, 'other', 'manifest.json')));
});

test('rejects unsafe mod id', async () => {
  await assert.rejects(uninstallMod(tmp(), '../x'), /ID/);
});
