// Download official Spine example exports (hero) for converter tests into cache/fixtures/spine/<ver>/.
// Not committed: the example assets belong to Esoteric Software.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILES = ['hero-pro.skel', 'hero-pro.json', 'hero.atlas', 'hero.png'];
for (const ver of ['4.0', '4.1', '4.2']) {
  const dir = path.join(root, 'cache/fixtures/spine', ver);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of FILES) {
    const url = `https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/${ver}/examples/hero/export/${f}`;
    const res = await fetch(url);
    if (!res.ok) { console.log(`skip ${ver}/${f}: ${res.status}`); continue; }
    fs.writeFileSync(path.join(dir, f), Buffer.from(await res.arrayBuffer()));
    console.log(`${ver}/${f}`);
  }
}
