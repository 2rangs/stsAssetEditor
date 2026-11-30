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

test('NovelAI settings never echo the token; generate proxies to NovelAI', async () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  let seenAuth = null;
  const fake = http.createServer(async (req, res) => {
    seenAuth = req.headers.authorization; for await (const _ of req);
    const { default: zlib } = await import('node:zlib');
    const comp = zlib.deflateRawSync(png), name = Buffer.from('image_0.png');
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(comp.length, 18); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(comp.length, 20); c.writeUInt16LE(name.length, 28);
    const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + name.length, 12); e.writeUInt32LE(30 + name.length + comp.length, 16);
    res.writeHead(200, { 'content-type': 'application/zip' }); res.end(Buffer.concat([h, name, comp, c, name, e]));
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r)); servers.push(fake);
  const dir = tmp();
  const server = createApp({ root: dir, webDir: dir, pathOpts: { platform: 'darwin', home: tmp(), env: {} }, novelaiEndpoint: `http://127.0.0.1:${fake.address().port}` });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };

  assert.equal((await call('POST', '/api/ai/generate', { prompt: 'x' })).status, 401);
  const put = await call('PUT', '/api/config', { novelaiToken: 'pst-secret', novelaiModel: 'nai-diffusion-4-5-full' });
  assert.equal(put.body.novelai.tokenSet, true);
  assert.equal(put.body.novelai.model, 'nai-diffusion-4-5-full');
  assert.ok(!JSON.stringify(put.body).includes('pst-secret'));
  assert.ok(!JSON.stringify((await call('GET', '/api/config')).body).includes('pst-secret'));
  const gen = await call('POST', '/api/ai/generate', { prompt: '1girl', width: 64, height: 64 });
  assert.equal(gen.status, 200, JSON.stringify(gen.body));
  assert.equal(seenAuth, 'Bearer pst-secret');
  assert.deepEqual(Buffer.from(gen.body.images[0], 'base64'), png);
});

test('replacement files are also served under a versioned path (cache busting for the Spine player)', async () => {
  const { j } = await start({ platform: 'darwin', home: tmp(), env: {} });
  await j('POST', '/api/projects', { id: 'm7' });
  const sk = Buffer.concat([Buffer.alloc(8, 1), Buffer.from([7]), Buffer.from('4.2.43'), Buffer.alloc(8)]);
  const files = [
    { name: 'h.skel', b64: sk.toString('base64') },
    { name: 'h.atlas', b64: Buffer.from('h.png\nsize:4,4\nr\nbounds:0,0,4,4\n').toString('base64') },
    { name: 'h.png', b64: solidPng(4, 4, [1, 2, 3, 255]).toString('base64') },
  ];
  const aid = encodeURIComponent('animations/monsters/architect/architect_skel_data.tres');
  await j('PUT', `/api/projects/m7/replacements/${aid}`, { files });
  const png = await j('GET', `/api/projects/m7/replacements/${aid}/v/123/h.png`);
  assert.equal(png.status, 200);
  assert.equal(png.type, 'image/png');
});

test('talk-to-animate: Claude keys become the served animation; key never echoed', { skip: !fs.existsSync(new URL('../cache/fixtures/spine/4.1/hero-pro.skel', import.meta.url)) }, async () => {
  let seenBody = null;
  const fakeClaude = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    seenBody = JSON.parse(Buffer.concat(chunks));
    const reply = { summary: '내려찍기', keys: [{ bone: 'root', time: 0, rotate: 0, x: null, y: null, scaleX: null, scaleY: null }, { bone: 'root', time: 0.2, rotate: -30, x: null, y: null, scaleX: null, scaleY: null }] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: seenBody.model, content: [{ type: 'text', text: JSON.stringify(reply) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
  await new Promise((r) => fakeClaude.listen(0, '127.0.0.1', r)); servers.push(fakeClaude);
  const dir = tmp();
  const server = createApp({ root: dir, webDir: dir, pathOpts: { platform: 'darwin', home: tmp(), env: {} }, claudeBaseURL: `http://127.0.0.1:${fakeClaude.address().port}` });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }); const ct = r.headers.get('content-type') || ''; return { status: r.status, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };

  const put = await call('PUT', '/api/config', { anthropicApiKey: 'sk-ant-secret' });
  assert.equal(put.body.claude.keySet, true);
  assert.ok(!JSON.stringify(put.body).includes('sk-ant-secret'));
  await call('POST', '/api/projects', { id: 'm8' });
  const heroDir = new URL('../cache/fixtures/spine/4.1/', import.meta.url);
  const files = ['hero-pro.skel', 'hero.atlas', 'hero.png'].map((name) => ({ name, b64: fs.readFileSync(new URL(name, heroDir)).toString('base64') }));
  const aid = encodeURIComponent('animations/characters/ironclad/ironclad_skel_data.tres');
  await call('PUT', `/api/projects/m8/replacements/${aid}`, { files });
  const r = await call('POST', `/api/projects/m8/replacements/${aid}/ai-animate`, { animation: 'attack', description: '내려찍기' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.summary, '내려찍기');
  assert.match(JSON.stringify(seenBody.messages), /내려찍기/);
  const skel = (await call('GET', `/api/projects/m8/replacements/${aid}/hero-pro.skel`)).body;
  const d = readSkeleton('4.2', skel, fs.readFileSync(new URL('hero.atlas', heroDir), 'utf8'));
  const S = loadRuntime('4.2');
  const rot = d.findAnimation('attack').timelines.find((t) => t instanceof S.RotateTimeline && t.boneIndex === 0);
  assert.ok(rot && Array.from(rot.frames).includes(-30));
  assert.equal((await call('PUT', `/api/projects/m8/replacements/${aid}/custom-animation`, { animation: 'attack', spec: null })).status, 200);
});
