import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { buildImageRequest, unzipFiles, generateImages } from '../server/novelai.js';
import { solidPng } from '../server/png.js';

// Minimal ZIP writer (deflate) for the fake server.
function zip(files) {
  const parts = [], central = [];
  let off = 0;
  for (const f of files) {
    const comp = zlib.deflateRawSync(f.data), name = Buffer.from(f.name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    parts.push(h, name, comp); central.push(c, name); off += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, e]);
}

test('unzipFiles reads deflated entries', () => {
  const png = solidPng(3, 3, [1, 2, 3, 255]);
  assert.deepEqual(unzipFiles(zip([{ name: 'image_0.png', data: png }])), [{ name: 'image_0.png', data: png }]);
});

test('v4 request uses v4_prompt captions and img2img fields', () => {
  const r = buildImageRequest({ model: 'nai-diffusion-4-5-full', prompt: '1girl, smile', negative: 'nsfw', width: 832, height: 1216, image: 'QUJD', strength: 0.6, seed: 7, samples: 2 });
  assert.equal(r.action, 'img2img');
  assert.equal(r.input, '1girl, smile');
  assert.equal(r.parameters.v4_prompt.caption.base_caption, '1girl, smile');
  assert.equal(r.parameters.v4_negative_prompt.caption.base_caption, 'nsfw');
  assert.equal(r.parameters.image, 'QUJD');
  assert.equal(r.parameters.strength, 0.6);
  assert.equal(r.parameters.n_samples, 2);
  assert.equal(r.parameters.width % 64, 0);
  const g = buildImageRequest({ model: 'nai-diffusion-3', prompt: 'a', width: 830, height: 1200 });
  assert.equal(g.action, 'generate');
  assert.equal(g.parameters.v4_prompt, undefined);
  assert.deepEqual([g.parameters.width, g.parameters.height], [832, 1216], 'rounded to multiples of 64');
});

const servers = [];
after(() => servers.forEach((s) => s.close()));

test('generateImages posts with the bearer token and returns PNGs; errors carry the message', async () => {
  let seen = null;
  const png = solidPng(4, 4, [9, 9, 9, 255]);
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) };
    if (seen.body.input === 'fail') { res.writeHead(402, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ message: 'Not enough Anlas' })); }
    res.writeHead(200, { 'content-type': 'application/zip' }); res.end(zip([{ name: 'image_0.png', data: png }]));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); servers.push(srv);
  const endpoint = `http://127.0.0.1:${srv.address().port}`;
  const out = await generateImages({ endpoint, token: 'pst-abc', model: 'nai-diffusion-4-5-full', prompt: 'x', width: 64, height: 64 });
  assert.equal(seen.url, '/ai/generate-image');
  assert.equal(seen.auth, 'Bearer pst-abc');
  assert.deepEqual(out, [png]);
  await assert.rejects(generateImages({ endpoint, token: 't', model: 'nai-diffusion-3', prompt: 'fail', width: 64, height: 64 }), /Not enough Anlas/);
  await assert.rejects(generateImages({ endpoint, token: '', model: 'm', prompt: 'x' }), /토큰/);
});
