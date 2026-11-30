import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/api.js';
import { solidPng } from '../server/png.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
const real = process.env.STS2_PCK;
const servers = [];
after(() => servers.forEach((s) => s.close()));

async function start(pathOpts) {
  const dir = tmp();
  const server = createApp({ root: dir, webDir: path.join(dir, 'web'), pathOpts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const j = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: method === 'GET' ? {} : { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') };
  };
  return { base, j, dir };
}

test('config reports problems when game missing, and accepts overrides', async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  const r = await j('GET', '/api/config');
  assert.equal(r.status, 200);
  assert.equal(r.body.pckPath, null);
  assert.ok(r.body.problems.length > 0);
  const p = await j('PUT', '/api/config', { pckPath: '/nope/x.pck' });
  assert.equal(p.body.pckPath, '/nope/x.pck');
  assert.equal(p.body.pckExists, false);
});

test('assets unavailable without pck gives 409', async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  assert.equal((await j('GET', '/api/assets')).status, 409);
});

test('assets list and original files', { skip: !real }, async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  await j('PUT', '/api/config', { pckPath: real });
  const list = await j('GET', '/api/assets');
  assert.equal(list.status, 200);
  const iron = list.body.find((a) => a.id === 'animations/characters/ironclad/ironclad_skel_data.tres');
  assert.ok(iron);
  const id = encodeURIComponent(iron.id);
  const skel = await j('GET', `/api/assets/${id}/orig/ironclad.skel`);
  assert.equal(skel.status, 200);
  assert.equal(skel.body.subarray(9, 15).toString(), '4.2.43');
  const atlas = await j('GET', `/api/assets/${id}/orig/ironclad.atlas`);
  assert.match(atlas.body.toString(), /^ironclad\.png/);
  const page = await j('GET', `/api/assets/${id}/orig/ironclad_2.png`);
  assert.equal(page.type, 'image/webp');
  assert.equal((await j('GET', `/api/assets/${id}/orig/nope.png`)).status, 404);
  const refs = await j('GET', `/api/assets/${id}/refs`);
  assert.deepEqual(refs.body.slots.sort(), ['eye_attach_slot', 'slash_mesh']);
});

test('project + replacement upload over HTTP', async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  assert.equal((await j('POST', '/api/projects', { id: 'm1', name: 'M1' })).status, 200);
  const sk = Buffer.concat([Buffer.alloc(8, 1), Buffer.from([7]), Buffer.from('4.2.43'), Buffer.alloc(8)]);
  const files = [
    { name: 'h.skel', b64: sk.toString('base64') },
    { name: 'h.atlas', b64: Buffer.from('h.png\nsize:4,4\nr\nbounds:0,0,4,4\n').toString('base64') },
    { name: 'h.png', b64: solidPng(4, 4, [1, 2, 3, 255]).toString('base64') },
  ];
  const aid = encodeURIComponent('animations/monsters/architect/architect_skel_data.tres');
  const up = await j('PUT', `/api/projects/m1/replacements/${aid}`, { files });
  assert.equal(up.body.ok, true, JSON.stringify(up.body));
  const png = await j('GET', `/api/projects/m1/replacements/${aid}/h.png`);
  assert.equal(png.type, 'image/png');
  const bad = await j('PUT', `/api/projects/m1/replacements/${aid}`, { files: files.slice(0, 2) });
  assert.equal(bad.body.ok, false);
  assert.equal((await j('DELETE', `/api/projects/m1/replacements/${aid}`)).status, 200);
  assert.deepEqual((await j('GET', '/api/projects/m1')).body.replacements, {});
});

test('build, install, status, uninstall over HTTP', { skip: !real || !fs.existsSync(new URL('../cache/fixtures/spine/4.1/hero-pro.skel', import.meta.url)) }, async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  const mods = tmp();
  await j('PUT', '/api/config', { pckPath: real, modsDir: mods });
  await j('POST', '/api/projects', { id: 'm2', name: 'M2', author: 'me', version: '1.2.3' });
  const empty = await j('POST', '/api/projects/m2/build');
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /교체본/);

  const heroDir = new URL('../cache/fixtures/spine/4.1/', import.meta.url);
  const files = ['hero-pro.skel', 'hero.atlas', 'hero.png'].map((name) => ({ name, b64: fs.readFileSync(new URL(name, heroDir)).toString('base64') }));
  const aid = encodeURIComponent('animations/characters/ironclad/ironclad_skel_data.tres');
  assert.equal((await j('PUT', `/api/projects/m2/replacements/${aid}`, { files })).body.ok, true);

  const b = await j('POST', '/api/projects/m2/build');
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.fileCount, 7); // tres + skel(import,spskel) + atlas(import,spatlas) + 1 page(import,ctex)
  assert.equal((await j('GET', '/api/projects/m2/status')).body.installed, false);

  const inst = await j('POST', '/api/projects/m2/install');
  assert.equal(inst.status, 200, JSON.stringify(inst.body));
  const manifest = JSON.parse(fs.readFileSync(path.join(mods, 'm2', 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, '1.2.3');
  assert.ok(fs.existsSync(path.join(mods, 'm2', 'm2.pck')));
  const st = await j('GET', '/api/projects/m2/status');
  assert.equal(st.body.installed, true);
  assert.equal(st.body.modsDir, mods);

  assert.equal((await j('POST', '/api/projects/m2/uninstall')).status, 200);
  assert.ok(!fs.existsSync(path.join(mods, 'm2')));
});

test('install without modsDir configured gives 409', async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  await j('POST', '/api/projects', { id: 'm3' });
  assert.equal((await j('POST', '/api/projects/m3/install')).status, 409);
});

import http from 'node:http';
function raw(base, method, p, headers, body) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method, path: p, headers }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('rejects foreign Host (DNS rebinding)', async () => {
  const { base } = await start({ platform: 'darwin', home: tmp(), env: {} });
  assert.equal(await raw(base, 'GET', '/api/config', { host: 'evil.example:5177' }), 403);
  assert.equal(await raw(base, 'GET', '/api/config', { host: `localhost:${new URL(base).port}` }), 200);
});

test('rejects cross-origin and non-JSON mutations (CSRF)', async () => {
  const { base } = await start({ platform: 'darwin', home: tmp(), env: {} });
  const host = new URL(base).host;
  const body = JSON.stringify({ id: 'x1' });
  assert.equal(await raw(base, 'POST', '/api/projects', { host, origin: 'https://evil.example', 'content-type': 'application/json' }, body), 403);
  assert.equal(await raw(base, 'POST', '/api/projects', { host, 'content-type': 'text/plain' }, body), 415);
  assert.equal(await raw(base, 'POST', '/api/projects/x1/uninstall', { host, 'content-type': 'text/plain' }), 415);
  assert.equal(await raw(base, 'POST', '/api/projects', { host, origin: base, 'content-type': 'application/json' }, body), 200);
});

test('animation map over HTTP', { skip: !fs.existsSync(new URL('../cache/fixtures/spine/4.1/hero-pro.skel', import.meta.url)) }, async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  await j('POST', '/api/projects', { id: 'm5' });
  const dir = new URL('../cache/fixtures/spine/4.1/', import.meta.url);
  const files = ['hero-pro.skel', 'hero.atlas', 'hero.png'].map((name) => ({ name, b64: fs.readFileSync(new URL(name, dir)).toString('base64') }));
  const aid = encodeURIComponent('animations/characters/ironclad/ironclad_skel_data.tres');
  assert.equal((await j('PUT', `/api/projects/m5/replacements/${aid}`, { files })).body.ok, true);
  const list = await j('GET', `/api/projects/m5/replacements/${aid}/animations`);
  assert.ok(list.body.animations.some((a) => a.name === 'idle'));
  const put = await j('PUT', `/api/projects/m5/replacements/${aid}/animations`, { map: { idle_loop: 'idle' } });
  assert.deepEqual(put.body.map, { idle_loop: 'idle' });
  const bad = await j('PUT', `/api/projects/m5/replacements/${aid}/animations`, { map: { idle_loop: 'nope' } });
  assert.equal(bad.status, 400);
});

import { readSkeleton, loadRuntime } from '../server/spine-runtimes.js';

test('served and built skeleton carry game events and fallbacks', { skip: !real || !fs.existsSync(new URL('../cache/fixtures/spine/4.1/hero-pro.skel', import.meta.url)) }, async () => {
  const { j, base } = await start({ platform: 'darwin', home: tmp(), env: {} });
  await j('PUT', '/api/config', { pckPath: real });
  await j('POST', '/api/projects', { id: 'm6' });
  const dir = new URL('../cache/fixtures/spine/4.1/', import.meta.url);
  const files = ['hero-pro.skel', 'hero.atlas', 'hero.png'].map((name) => ({ name, b64: fs.readFileSync(new URL(name, dir)).toString('base64') }));
  const aid = encodeURIComponent('animations/characters/ironclad/ironclad_skel_data.tres');
  await j('PUT', `/api/projects/m6/replacements/${aid}`, { files });
  await j('PUT', `/api/projects/m6/replacements/${aid}/animations`, { map: { idle_loop: 'idle', attack: 'attack' } });

  const game = await j('GET', `/api/assets/${aid}/game`);
  assert.ok(game.body.animations.find((a) => a.name === 'attack').events.some((e) => e.name === 'attack_slash_start'));

  const skel = (await j('GET', `/api/projects/m6/replacements/${aid}/hero-pro.skel`)).body;
  const d = readSkeleton('4.2', skel, fs.readFileSync(new URL('hero.atlas', dir), 'utf8'));
  for (const n of ['idle_loop', 'attack', 'attack_heavy', 'cast', 'die', 'hurt', 'low_health_loop', 'relaxed_loop']) assert.ok(d.findAnimation(n), n);
  const S = loadRuntime('4.2');
  const evs = d.findAnimation('attack').timelines.find((t) => t instanceof S.EventTimeline).events.map((e) => e.data.name);
  assert.ok(evs.includes('attack_slash_start'), evs.join());
});
