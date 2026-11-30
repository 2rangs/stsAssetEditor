// Copy browser libraries into web/vendor (run after npm install): Spine web player, ag-psd.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.join(root, 'node_modules/@esotericsoftware/spine-player/dist');
const dst = path.join(root, 'web/vendor');
fs.mkdirSync(dst, { recursive: true });
for (const f of ['iife/spine-player.min.js', 'spine-player.css']) fs.copyFileSync(path.join(src, f), path.join(dst, path.basename(f)));
// PSD reader for layered characters (MIT, exposes window.agPsd).
fs.copyFileSync(path.join(root, 'node_modules/ag-psd/dist/bundle.js'), path.join(dst, 'ag-psd.js'));
console.log('vendored spine-player →', dst);
