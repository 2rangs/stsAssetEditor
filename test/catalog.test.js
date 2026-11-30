import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openPck } from '../server/pck.js';
import { buildCatalog, resolveImported } from '../server/catalog.js';

const real = process.env.STS2_PCK;
const cacheDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cat-'));

test('catalog handles multi-skeleton folders', { skip: !real }, async () => {
  const pck = await openPck(real);
  const cat = await buildCatalog(pck, cacheDir());
  const ids = new Set(cat.map((a) => a.id));
  assert.equal(ids.size, cat.length);
  const deci = cat.filter((a) => a.folder === 'animations/monsters/decimillipede');
  assert.ok(new Set(deci.map((a) => a.skelPath)).size >= 3);
  assert.ok(cat.some((a) => a.folder === 'animations/monsters/axebot' && a.name === 'axe_bot'));
  assert.ok(cat.filter((a) => a.category === 'monsters').length >= 100);
  const iron = cat.find((a) => a.id === 'animations/characters/ironclad/ironclad_skel_data.tres');
  assert.equal(iron.pages.length, 4);
  assert.equal(iron.pages[0], 'animations/characters/ironclad/ironclad.png');
  assert.ok(iron.scenes.includes('scenes/creature_visuals/ironclad.tscn'));
  assert.equal(iron.category, 'characters');
});

test('resolveImported', { skip: !real }, async () => {
  const pck = await openPck(real);
  assert.match(await resolveImported(pck, 'animations/characters/ironclad/ironclad.skel'), /^\.godot\/imported\/ironclad\.skel-[0-9a-f]{32}\.spskel$/);
});
