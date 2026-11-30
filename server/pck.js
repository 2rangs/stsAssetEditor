// Godot PCK v3 reader/writer (Godot 4.5). Reads by offset; never loads the whole pack.
import fs from 'node:fs';
import crypto from 'node:crypto';

const MAGIC = 0x43504447; // "GDPC"
const FLAG_REL_FILEBASE = 2;
const ALIGN = 16;
const HEADER_SIZE = 4 + 4 + 12 + 4 + 8 + 8 + 64; // 104

const align = (n, a = ALIGN) => (n + a - 1) & ~(a - 1);

export async function openPck(path) {
  const fh = await fs.promises.open(path, 'r');
  try {
    const head = Buffer.alloc(HEADER_SIZE);
    await fh.read(head, 0, HEADER_SIZE, 0);
    if (head.readUInt32LE(0) !== MAGIC) throw new Error(`Not a Godot PCK: ${path}`);
    const packVersion = head.readUInt32LE(4);
    if (packVersion !== 3) throw new Error(`Unsupported PCK version ${packVersion}`);
    const version = { major: head.readUInt32LE(8), minor: head.readUInt32LE(12), patch: head.readUInt32LE(16) };
    const flags = head.readUInt32LE(20);
    if (flags & 1) throw new Error('Encrypted PCK directories are not supported');
    const fileBase = head.readBigUInt64LE(24);
    const dirOffset = head.readBigUInt64LE(32);
    const { size } = await fh.stat();
    const dir = Buffer.alloc(size - Number(dirOffset));
    await fh.read(dir, 0, dir.length, Number(dirOffset));
    const entries = new Map();
    const count = dir.readUInt32LE(0);
    let p = 4;
    for (let i = 0; i < count; i++) {
      const len = dir.readUInt32LE(p); p += 4;
      const name = dir.subarray(p, p + len).toString('utf8').replace(/\0+$/, ''); p += len;
      const offset = dir.readBigUInt64LE(p); p += 8;
      const sz = Number(dir.readBigUInt64LE(p)); p += 8;
      const md5 = Buffer.from(dir.subarray(p, p + 16)); p += 16;
      p += 4; // per-file flags
      entries.set(name.replace(/^res:\/\//, ''), { offset: flags & FLAG_REL_FILEBASE ? fileBase + offset : offset, size: sz, md5 });
    }
    return { path, fileBase, entries, version };
  } finally {
    await fh.close();
  }
}

export async function readPckFile(pck, relPath) {
  const e = pck.entries.get(relPath);
  if (!e) throw Object.assign(new Error(`Not in PCK: ${relPath}`), { code: 'ENOENT' });
  const fh = await fs.promises.open(pck.path, 'r');
  try {
    const buf = Buffer.alloc(e.size);
    await fh.read(buf, 0, e.size, Number(e.offset));
    return buf;
  } finally {
    await fh.close();
  }
}

export async function writePck(outPath, files, engine = { major: 4, minor: 5, patch: 1 }) {
  const fileBase = align(HEADER_SIZE);
  const parts = [];
  const dirEntries = [];
  let off = 0;
  for (const f of files) {
    dirEntries.push({ path: f.path, offset: off, size: f.data.length, md5: crypto.createHash('md5').update(f.data).digest() });
    parts.push(f.data);
    const padded = align(f.data.length);
    if (padded > f.data.length) parts.push(Buffer.alloc(padded - f.data.length));
    off += padded;
  }
  const dirOffset = fileBase + off;
  const head = Buffer.alloc(fileBase);
  head.writeUInt32LE(MAGIC, 0);
  head.writeUInt32LE(3, 4);
  head.writeUInt32LE(engine.major, 8);
  head.writeUInt32LE(engine.minor, 12);
  head.writeUInt32LE(engine.patch, 16);
  head.writeUInt32LE(FLAG_REL_FILEBASE, 20);
  head.writeBigUInt64LE(BigInt(fileBase), 24);
  head.writeBigUInt64LE(BigInt(dirOffset), 32);
  const dirParts = [u32(dirEntries.length)];
  for (const e of dirEntries) {
    const name = Buffer.from(e.path, 'utf8');
    const padded = Buffer.alloc(align(name.length, 4));
    name.copy(padded);
    dirParts.push(u32(padded.length), padded, u64(e.offset), u64(e.size), e.md5, u32(0));
  }
  await fs.promises.writeFile(outPath, Buffer.concat([head, ...parts, ...dirParts]));
}

function u32(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }
function u64(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; }
