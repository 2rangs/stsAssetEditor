import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openPck, readPckFile } from '../server/pck.js';
import { buildCatalog, resolveImported } from '../server/catalog.js';
import { parseSpatlas, atlasPages, parseImport, parseTresExtResources } from '../server/godot.js';
import { parseCtex } from '../server/ctex.js';
import { solidPng } from '../server/png.js';
import { buildReplacementFiles, buildModPck, makeManifest, installMod, uninstallMod, MARKER, MOD_SUFFIX } from '../server/modbuild.js';

const real = process.env.STS2_PCK;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mod-'));
let ctx;
async function game() {
  if (ctx) return ctx;
  const pck = await openPck(real);
  const cat = await buildCatalog(pck, tmp());
  const byId = (id) => cat.find((a) => a.id === id);
  const iron = byId('animations/characters/ironclad/ironclad_skel_data.tres');
  const skel = await readPckFile(pck, await resolveImported(pck, iron.skelPath));
  ctx = { pck, cat, byId, iron, skel };
  return ctx;
}
const pages = (n) => Array.from({ length: n }, (_, i) => solidPng(4 + i, 4, [255, 0, 255, 255]));
const newAtlas = (n) => Array.from({ length: n }, (_, i) => `p${i}.png\nsize:4,4\nfilter:Linear,Linear\nr${i}\nbounds:0,0,4,4\n`).join('\n');
const byPath = (files) => new Map(files.map((f) => [f.path, f]));

test('replacement goes to asset-private paths and repoints only the skel_data', { skip: !real }, async () => {
  const { pck, iron, skel } = await game();
  const files = byPath(await buildReplacementFiles(pck, iron, { skel, atlasText: newAtlas(4), pages: pages(4) }));

  // No original game file is overwritten except the asset's own _skel_data.tres.
  const overwritten = [...files.keys()].filter((p) => pck.entries.has(p));
  assert.deepEqual(overwritten, [iron.id]);

  const base = `animations/characters/ironclad/ironclad${MOD_SUFFIX}`;
  const ext = parseTresExtResources(files.get(iron.id).data.toString());
  assert.deepEqual(ext.map((e) => e.path).sort(), [`${base}.atlas`, `${base}.skel`]);
  assert.doesNotMatch(files.get(iron.id).data.toString(), /^\[ext_resource [^\]]*uid=[^\]]*__sts2ms/m);
  assert.match(files.get(iron.id).data.toString(), /animation_mixes/);

  const skelRemap = parseImport(files.get(`${base}.skel.import`).data.toString());
  assert.equal(skelRemap.importer, 'spine.skel');
  assert.deepEqual(files.get(skelRemap.remapPath).data, skel);

  const atlasRemap = parseImport(files.get(`${base}.atlas.import`).data.toString());
  const spatlas = parseSpatlas(files.get(atlasRemap.remapPath).data);
  assert.equal(spatlas.source_path, `res://${base}.atlas`);
  assert.deepEqual(atlasPages(spatlas.atlas_data), [`ironclad${MOD_SUFFIX}.png`, `ironclad${MOD_SUFFIX}_2.png`, `ironclad${MOD_SUFFIX}_3.png`, `ironclad${MOD_SUFFIX}_4.png`]);

  for (const pg of atlasPages(spatlas.atlas_data)) {
    const imp = parseImport(files.get(`animations/characters/ironclad/${pg}.import`).data.toString());
    assert.equal(imp.importer, 'texture');
    assert.equal(parseCtex(files.get(imp.remapPath).data).dataFormat, 1);
  }
  assert.equal(files.size, 1 + 2 * 2 + 4 * 2);
});

test('replacing combat ironclad leaves merchant ironclad files untouched', { skip: !real }, async () => {
  const { pck, byId, iron, skel } = await game();
  const merchant = byId('animations/merchant/ironclad/ironclad_merchant_skel_data.tres');
  assert.equal(merchant.skelPath, iron.skelPath); // they share the skeleton in the game
  const files = byPath(await buildReplacementFiles(pck, iron, { skel, atlasText: newAtlas(1), pages: pages(1) }));
  const protectedPaths = [merchant.id, `${merchant.skelPath}.import`, await resolveImported(pck, merchant.skelPath), await resolveImported(pck, merchant.atlasPath)];
  for (const p of protectedPaths) assert.ok(!files.has(p), p);
});

test('character_select extra pages get a remap path', { skip: !real }, async () => {
  const { pck, byId, skel } = await game();
  const cs = byId('animations/character_select/ironclad/characterselect_ironclad_skel_data.tres');
  const files = await buildReplacementFiles(pck, cs, { skel, atlasText: newAtlas(3), pages: pages(3) });
  const imports = files.filter((f) => f.path.endsWith('.png.import'));
  assert.equal(imports.length, 3);
  for (const f of imports) assert.match(parseImport(f.data.toString()).remapPath, /^\.godot\/imported\/.+\.ctex$/);
});

test('extra page names never collide with existing game files', { skip: !real }, async () => {
  const { pck, byId, skel } = await game();
  const owl = byId('animations/monsters/owl_magistrate/owl_magistrate_skel_data.tres');
  assert.ok(pck.entries.has('animations/monsters/owl_magistrate/owl_magistrate_2.png.import'));
  const files = await buildReplacementFiles(pck, owl, { skel, atlasText: newAtlas(2), pages: pages(2) });
  for (const f of files) if (f.path !== owl.id) assert.ok(!pck.entries.has(f.path), f.path);
});

test('page count must match atlas', { skip: !real }, async () => {
  const { pck, iron, skel } = await game();
  await assert.rejects(buildReplacementFiles(pck, iron, { skel, atlasText: newAtlas(3), pages: pages(2) }), /페이지/);
});

test('manifest shape', () => {
  assert.deepEqual(makeManifest({ id: 'my_mod', name: 'My Mod', author: 'me', version: '1.0.0', description: 'd' }), {
    id: 'my_mod', name: 'My Mod', author: 'me', description: 'd', version: '1.0.0',
    has_pck: true, has_dll: false, dependencies: [], affects_gameplay: false, min_game_version: '0.111.1',
  });
});

test('build, install, uninstall', { skip: !real }, async () => {
  const { pck, iron, skel } = await game();
  const out = tmp(), mods = tmp();
  const r = await buildModPck(pck, { id: 'tmod', name: 'T', author: 'a', version: '0.0.1', description: '' },
    [{ asset: iron, repl: { skel, atlasText: newAtlas(4), pages: pages(4) } }], out);
  assert.equal(r.fileCount, 13);
  assert.equal((await openPck(r.pckPath)).entries.size, 13);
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
