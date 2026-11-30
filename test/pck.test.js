import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openPck, readPckFile, writePck } from '../server/pck.js';

const tmpFile = (n) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pck-')), n);

test('round trip', async () => {
  const out = tmpFile('t.pck');
  await writePck(out, [
    { path: 'a/b.txt', data: Buffer.from('hi') },
    { path: '.godot/imported/x.ctex', data: Buffer.alloc(1000, 7) },
  ]);
  const pck = await openPck(out);
  assert.equal(pck.entries.size, 2);
  assert.deepEqual(pck.version, { major: 4, minor: 5, patch: 1 });
  assert.equal((await readPckFile(pck, 'a/b.txt')).toString(), 'hi');
  assert.deepEqual(await readPckFile(pck, '.godot/imported/x.ctex'), Buffer.alloc(1000, 7));
  assert.deepEqual(pck.entries.get('a/b.txt').md5, crypto.createHash('md5').update('hi').digest());
});

test('missing file throws ENOENT', async () => {
  const out = tmpFile('t.pck');
  await writePck(out, [{ path: 'a', data: Buffer.from('x') }]);
  const pck = await openPck(out);
  await assert.rejects(readPckFile(pck, 'nope'), { code: 'ENOENT' });
});

test('reads real game index', { skip: !process.env.STS2_PCK }, async () => {
  const pck = await openPck(process.env.STS2_PCK);
  assert.equal(pck.entries.size, 12451);
  assert.ok(pck.entries.has('animations/characters/ironclad/ironclad.skel.import'));
  const imp = await readPckFile(pck, 'animations/characters/ironclad/ironclad.skel.import');
  assert.match(imp.toString(), /spine\.skel/);
});
