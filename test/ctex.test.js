import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCtex, pngToCtex, ctexToBrowserImage, ctexToPng } from '../server/ctex.js';
import { pngSize, solidPng } from '../server/png.js';

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url));
const cache = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ctex-'));

test('solidPng has requested size', () => {
  assert.deepEqual(pngSize(solidPng(10, 7, [255, 0, 255, 255])), { width: 10, height: 7 });
});

test('pngToCtex header', () => {
  const c = parseCtex(pngToCtex(solidPng(10, 7, [255, 0, 255, 255])));
  assert.deepEqual(
    { width: c.width, height: c.height, origWidth: c.origWidth, origHeight: c.origHeight, dataFormat: c.dataFormat, imageFormat: c.imageFormat, mipmaps: c.mipmaps },
    { width: 10, height: 7, origWidth: 10, origHeight: 7, dataFormat: 1, imageFormat: 5, mipmaps: 0 });
});

test('pngToCtex copies template flags', () => {
  const tpl = fx('webp_header.bin');
  const c = parseCtex(pngToCtex(solidPng(2, 2, [0, 0, 0, 255]), tpl));
  assert.equal(c.flags, parseCtex(tpl).flags);
});

test('png ctex decodes back to png', async () => {
  const img = await ctexToBrowserImage(pngToCtex(solidPng(10, 7, [1, 2, 3, 255])), cache());
  assert.equal(img.mime, 'image/png');
  assert.deepEqual(pngSize(img.data), { width: 10, height: 7 });
});

test('parse real webp header', () => {
  const c = parseCtex(fx('webp_header.bin'));
  assert.equal(c.origWidth, 1329);
  assert.equal(c.origHeight, 269);
  assert.equal(c.dataFormat, 2);
});

test('webp ctex served as webp and converts to png', async () => {
  const buf = fx('small_webp.ctex');
  const img = await ctexToBrowserImage(buf, cache());
  assert.equal(img.mime, 'image/webp');
  assert.equal(img.data.subarray(0, 4).toString(), 'RIFF');
  assert.deepEqual(pngSize(await ctexToPng(buf, cache())), { width: 19, height: 49 });
});

test('bc7 ctex decodes to cropped png', async () => {
  const img = await ctexToBrowserImage(fx('bc7.ctex'), cache());
  assert.equal(img.mime, 'image/png');
  assert.deepEqual(pngSize(img.data), { width: 85, height: 85 });
});

test('png ctex payload has Godot "PNG " fourcc (lossless_unpack_png)', () => {
  const png = solidPng(3, 2, [9, 9, 9, 255]);
  const c = pngToCtex(png);
  const h = parseCtex(c);
  const size = c.readUInt32LE(h.payloadOffset);
  const payload = c.subarray(h.payloadOffset + 4, h.payloadOffset + 4 + size);
  assert.equal(payload.subarray(0, 4).toString('latin1'), 'PNG ');
  assert.deepEqual(payload.subarray(4), png);
  assert.equal(c.length, h.payloadOffset + 4 + size);
});
