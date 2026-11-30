import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseAtlasRegions, usedRegions } from '../web/views/partsmap-core.js';
import { loadRuntime, readSkeleton } from '../server/spine-runtimes.js';
import { parseSpatlas } from '../server/godot.js';

const ironAtlas = () => parseSpatlas(fs.readFileSync(new URL('./fixtures/ironclad.spatlas', import.meta.url))).atlas_data;

test('parses every region with page, bounds and rotation', () => {
  const pages = parseAtlasRegions(ironAtlas());
  assert.deepEqual(pages.map((p) => [p.name, p.width, p.height]), [['ironclad.png', 1329, 269], ['ironclad_2.png', 142, 480], ['ironclad_3.png', 492, 107], ['ironclad_4.png', 19, 49]]);
  const total = pages.reduce((n, p) => n + p.regions.length, 0);
  assert.equal(total, 83);
  const backMask = pages[0].regions.find((r) => r.name === 'back mask');
  assert.deepEqual([backMask.x, backMask.y, backMask.w, backMask.h, backMask.rotate], [417, 5, 56, 49, 0]);
  const belt = pages[0].regions.find((r) => r.name === 'belt');
  // bounds give the unrotated size; a 90° packed region occupies height × width on the page
  assert.deepEqual([belt.x, belt.y, belt.w, belt.h, belt.rotate, belt.pageW, belt.pageH], [1038, 184, 83, 33, 90, 33, 83]);
  assert.ok(pages[1].regions.some((r) => r.name === 'attack/bod attack'));
});

test('parses legacy atlas format (xy/size/rotate:true)', () => {
  const legacy = 'a.png\nsize: 64,64\nformat: RGBA8888\nfilter: Linear,Linear\nrepeat: none\npart\n  rotate: true\n  xy: 2, 4\n  size: 10, 20\n  orig: 10, 20\n  offset: 0, 0\n  index: -1\n';
  const [page] = parseAtlasRegions(legacy);
  assert.deepEqual([page.name, page.width], ['a.png', 64]);
  const r = page.regions[0];
  assert.deepEqual([r.name, r.x, r.y, r.w, r.h, r.rotate, r.pageW, r.pageH], ['part', 2, 4, 10, 20, 90, 20, 10]);
});

const heroDir = new URL('../cache/fixtures/spine/4.2/', import.meta.url);
const haveHero = fs.existsSync(new URL('hero-pro.skel', heroDir));

test('usedRegions lists the atlas regions an animation shows', { skip: !haveHero }, () => {
  const S = loadRuntime('4.2');
  const atlasText = fs.readFileSync(new URL('hero.atlas', heroDir), 'utf8');
  const data = readSkeleton('4.2', fs.readFileSync(new URL('hero-pro.skel', heroDir)), atlasText);
  const all = new Set(parseAtlasRegions(atlasText).flatMap((p) => p.regions.map((r) => r.name)));
  const idle = usedRegions(S, data, 'idle');
  assert.ok(idle.size > 5);
  for (const n of idle) assert.ok(all.has(n), `${n} is an atlas region`);
  const setup = usedRegions(S, data, null);
  assert.ok(setup.size > 0);
});

import { fitRect } from '../web/views/partsmap-core.js';

test('fitRect keeps aspect (contain) or fills the part box (stretch)', () => {
  assert.deepEqual(fitRect(100, 50, 200, 200, 'contain'), { dw: 50, dh: 50 });
  assert.deepEqual(fitRect(100, 50, 400, 100, 'contain'), { dw: 100, dh: 25 });
  assert.deepEqual(fitRect(100, 50, 400, 100, 'stretch'), { dw: 100, dh: 50 });
  assert.deepEqual(fitRect(100, 50, 10, 10, 'cover'), { dw: 100, dh: 100 });
});

test('parses offsets (trimmed whitespace) with defaults', () => {
  const pages = parseAtlasRegions(ironAtlas());
  const belt2 = pages[0].regions.find((r) => r.name === 'belt 2');
  assert.deepEqual([belt2.ox, belt2.oy, belt2.ow, belt2.oh], [0, 1, 26, 36]);
  const backMask = pages[0].regions.find((r) => r.name === 'back mask');
  assert.deepEqual([backMask.ox, backMask.oy, backMask.ow, backMask.oh], [0, 0, 56, 49]);
});
