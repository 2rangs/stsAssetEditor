import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProjectStore } from '../server/projects.js';
import { solidPng } from '../server/png.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
const skel = (v) => { const b = Buffer.from(v); return Buffer.concat([Buffer.alloc(8, 1), Buffer.from([b.length + 1]), b, Buffer.alloc(8)]); };
const atlas = (...pages) => pages.map((p) => `${p}\nsize:4,4\nr\nbounds:0,0,4,4\n`).join('\n');
const ASSET = 'animations/characters/ironclad/ironclad_skel_data.tres';
const meta = { id: 'my_mod', name: 'My Mod', author: 'me', version: '0.1.0', description: '' };

test('create, list, get project', () => {
  const s = createProjectStore(tmp());
  s.createProject(meta);
  assert.deepEqual(s.listProjects().map((p) => p.id), ['my_mod']);
  assert.deepEqual(s.getProject('my_mod').replacements, {});
  assert.throws(() => s.createProject(meta), /이미/);
  assert.throws(() => s.createProject({ ...meta, id: 'Bad Id' }), /ID/);
});

test('rejects 4.1 skel', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: 'a.skel', data: skel('4.1.20') }, { name: 'a.atlas', data: Buffer.from(atlas('a.png')) }, { name: 'a.png', data: solidPng(4, 4, [0, 0, 0, 255]) }]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /4\.2/);
  assert.deepEqual(s.getProject('my_mod').replacements, {});
});

test('rejects missing atlas page', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: 'a.skel', data: skel('4.2.43') }, { name: 'a.atlas', data: Buffer.from(atlas('a.png', 'b.png')) }, { name: 'a.png', data: solidPng(4, 4, [0, 0, 0, 255]) }]);
  assert.equal(r.ok, false);
  assert.match(r.errors.join(' '), /b\.png/);
});

test('valid replacement stored and readable', () => {
  const dir = tmp();
  const s = createProjectStore(dir); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: 'hero.skel', data: skel('4.2.43') }, { name: 'hero.atlas', data: Buffer.from(atlas('hero.png', 'hero_2.png')) }, { name: 'hero.png', data: solidPng(4, 4, [0, 0, 0, 255]) }, { name: 'hero_2.png', data: solidPng(4, 4, [0, 0, 0, 255]) }]);
  assert.equal(r.ok, true, r.errors.join());
  const rep = s.getProject('my_mod').replacements[ASSET];
  assert.equal(rep.skel, 'hero.skel');
  assert.deepEqual(rep.pages, ['hero.png', 'hero_2.png']);
  assert.ok(s.readReplacementFile('my_mod', ASSET, 'hero_2.png').length > 0);
  const loaded = s.loadReplacement('my_mod', ASSET);
  assert.equal(loaded.pages.length, 2);
  assert.match(loaded.atlasText, /hero_2\.png/);
  assert.throws(() => s.readReplacementFile('my_mod', ASSET, '../project.json'), /파일/);
  s.removeReplacement('my_mod', ASSET);
  assert.deepEqual(s.getProject('my_mod').replacements, {});
});

test('rejects unsafe upload names', () => {
  const s = createProjectStore(tmp()); s.createProject(meta);
  const r = s.setReplacement('my_mod', ASSET, [{ name: '../x.skel', data: skel('4.2.43') }]);
  assert.equal(r.ok, false);
});
