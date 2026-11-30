// Godot 4 CompressedTexture2D (.ctex, "GST2") parse / decode / encode.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pngSize } from './png.js';

const run = promisify(execFile);

export const DATA_FORMAT = { IMAGE: 0, PNG: 1, WEBP: 2 };
const FORMAT_RGBA8 = 5;
const DXT_FOURCC = { 17: 'DXT1', 18: 'DXT3', 19: 'DXT5' };
const FORMAT_BPTC_RGBA = 22;
const DEFAULT_FLAGS = 0x0d000000;

export function parseCtex(buf) {
  if (buf.subarray(0, 4).toString('latin1') !== 'GST2') throw new Error('Not a ctex (GST2)');
  return {
    origWidth: buf.readUInt32LE(8),
    origHeight: buf.readUInt32LE(12),
    flags: buf.readUInt32LE(16),
    dataFormat: buf.readUInt32LE(0x24),
    width: buf.readUInt16LE(0x28),
    height: buf.readUInt16LE(0x2a),
    mipmaps: buf.readUInt32LE(0x2c),
    imageFormat: buf.readUInt32LE(0x30),
    payloadOffset: 0x34,
  };
}

// Godot's Image::lossless_unpack_png expects the stored data to start with the fourcc "PNG ".
const PNG_FOURCC = Buffer.from('PNG ', 'latin1');

export function pngToCtex(png, template) {
  const { width, height } = pngSize(png);
  const data = Buffer.concat([PNG_FOURCC, png]);
  const head = Buffer.alloc(0x38);
  head.write('GST2', 0, 'latin1');
  head.writeUInt32LE(1, 4);
  head.writeUInt32LE(width, 8);
  head.writeUInt32LE(height, 12);
  head.writeUInt32LE(template ? parseCtex(template).flags : DEFAULT_FLAGS, 16);
  head.writeUInt32LE(0xffffffff, 20);
  head.writeUInt32LE(DATA_FORMAT.PNG, 0x24);
  head.writeUInt16LE(width, 0x28);
  head.writeUInt16LE(height, 0x2a);
  head.writeUInt32LE(0, 0x2c);
  head.writeUInt32LE(FORMAT_RGBA8, 0x30);
  head.writeUInt32LE(data.length, 0x34);
  return Buffer.concat([head, data]);
}

function sizedPayload(buf, h) {
  const len = buf.readUInt32LE(h.payloadOffset);
  return buf.subarray(h.payloadOffset + 4, h.payloadOffset + 4 + len);
}

function pngPayload(buf, h) {
  const p = sizedPayload(buf, h);
  return p.subarray(0, 4).equals(PNG_FOURCC) ? p.subarray(4) : p;
}

export async function ctexToBrowserImage(buf, cacheDir) {
  const h = parseCtex(buf);
  if (h.dataFormat === DATA_FORMAT.WEBP) return { mime: 'image/webp', data: sizedPayload(buf, h) };
  if (h.dataFormat === DATA_FORMAT.PNG) return { mime: 'image/png', data: pngPayload(buf, h) };
  return { mime: 'image/png', data: await ctexToPng(buf, cacheDir) };
}

// Any ctex → PNG bytes (uses macOS sips for WebP and DXT/BC7). Cached by content hash.
export async function ctexToPng(buf, cacheDir) {
  const h = parseCtex(buf);
  if (h.dataFormat === DATA_FORMAT.PNG) return pngPayload(buf, h);
  fs.mkdirSync(cacheDir, { recursive: true });
  const key = crypto.createHash('sha1').update(buf).digest('hex');
  const out = path.join(cacheDir, `${key}.png`);
  if (fs.existsSync(out)) return fs.readFileSync(out);
  let src;
  if (h.dataFormat === DATA_FORMAT.WEBP) {
    src = path.join(cacheDir, `${key}.webp`);
    fs.writeFileSync(src, sizedPayload(buf, h));
  } else if (h.dataFormat === DATA_FORMAT.IMAGE && (DXT_FOURCC[h.imageFormat] || h.imageFormat === FORMAT_BPTC_RGBA)) {
    src = path.join(cacheDir, `${key}.dds`);
    fs.writeFileSync(src, toDds(buf.subarray(h.payloadOffset), h));
  } else {
    throw new Error(`Unsupported ctex format data=${h.dataFormat} image=${h.imageFormat}`);
  }
  try {
    await run('sips', ['-s', 'format', 'png', src, '--out', out]);
    if (h.width !== h.origWidth || h.height !== h.origHeight) {
      await run('sips', ['-c', String(h.origHeight), String(h.origWidth), '--cropOffset', '0', '0', out]);
    }
  } finally {
    fs.rmSync(src, { force: true });
  }
  return fs.readFileSync(out);
}

function toDds(data, h) {
  const bc7 = h.imageFormat === FORMAT_BPTC_RGBA;
  const hdr = Buffer.alloc(128);
  hdr.write('DDS ', 0, 'latin1');
  hdr.writeUInt32LE(124, 4);
  hdr.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, 8);
  hdr.writeUInt32LE(h.height, 12);
  hdr.writeUInt32LE(h.width, 16);
  hdr.writeUInt32LE(data.length, 20);
  hdr.writeUInt32LE(1, 28); // mip count
  hdr.writeUInt32LE(32, 76); // pixel format size
  hdr.writeUInt32LE(0x4, 80); // DDPF_FOURCC
  hdr.write(bc7 ? 'DX10' : DXT_FOURCC[h.imageFormat], 84, 'latin1');
  hdr.writeUInt32LE(0x1000, 108); // caps
  if (!bc7) return Buffer.concat([hdr, data]);
  const dx10 = Buffer.alloc(20);
  dx10.writeUInt32LE(98, 0); // DXGI_FORMAT_BC7_UNORM
  dx10.writeUInt32LE(3, 4); // TEXTURE2D
  dx10.writeUInt32LE(1, 12); // array size
  return Buffer.concat([hdr, dx10, data]);
}
