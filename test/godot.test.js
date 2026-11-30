import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseImport, parseTresExtResources, parseSpatlas, encodeSpatlas, atlasPages, renameAtlasPages, skelVersion, assertSkel42, sceneRefs } from '../server/godot.js';

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const ironAtlas = () => parseSpatlas(fx('ironclad.spatlas')).atlas_data;

function fakeSkel(version) {
  const v = Buffer.from(version);
  return Buffer.concat([Buffer.alloc(8, 1), Buffer.from([v.length + 1]), v, Buffer.alloc(16)]);
}

test('skelVersion reads real header', () => {
  assert.equal(skelVersion(fx('ironclad_skel_head.bin')), '4.2.43');
});

test('rejects non-4.2 skel', () => {
  assert.throws(() => assertSkel42(fakeSkel('4.1.20')), /Spine 4\.2 바이너리 \.skel만 지원합니다/);
  assert.throws(() => assertSkel42(Buffer.from('{"skeleton":{"spine":"4.2.43"}}')), /Spine 4\.2 바이너리 \.skel만 지원합니다/);
  assert.doesNotThrow(() => assertSkel42(fakeSkel('4.2.11')));
});

test('parseImport gives remap path', () => {
  const r = parseImport(fx('ironclad.png.import').toString());
  assert.equal(r.remapPath, '.godot/imported/ironclad.png-6e6d5a4e090068602492d98e503b50b1.ctex');
  assert.equal(r.importer, 'texture');
});

test('parseTresExtResources lists skel and atlas', () => {
  const r = parseTresExtResources(fx('ironclad_skel_data.tres').toString());
  assert.deepEqual(r.map((x) => x.path).sort(), ['animations/characters/ironclad/ironclad.atlas', 'animations/characters/ironclad/ironclad.skel']);
});

test('atlasPages lists ironclad pages', () => {
  assert.deepEqual(atlasPages(ironAtlas()), ['ironclad.png', 'ironclad_2.png', 'ironclad_3.png', 'ironclad_4.png']);
});

test('renameAtlasPages round trip', () => {
  const t = ironAtlas();
  const renamed = renameAtlasPages(t, ['a.png', 'b.png', 'c.png', 'd.png']);
  assert.deepEqual(atlasPages(renamed), ['a.png', 'b.png', 'c.png', 'd.png']);
  assert.equal(renameAtlasPages(renamed, atlasPages(t)), t);
});

test('spatlas encode keeps fields', () => {
  const o = parseSpatlas(fx('ironclad.spatlas'));
  const back = parseSpatlas(encodeSpatlas(o));
  assert.deepEqual(back, o);
  assert.deepEqual(Object.keys(back), Object.keys(o));
});

test('sceneRefs finds ironclad slots', () => {
  const r = sceneRefs(fx('ironclad.tscn').toString());
  assert.deepEqual(r.slots.sort(), ['eye_attach_slot', 'slash_mesh']);
  assert.deepEqual(r.bones, []);
});

test('sceneRefs finds bone names', () => {
  assert.deepEqual(sceneRefs('[node name="S" type="SpineBoneNode"]\nbone_name = "spark_attach"\n').bones, ['spark_attach']);
});
