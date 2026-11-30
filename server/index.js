// Entry point: node server/index.js  →  http://127.0.0.1:5177
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './api.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = Number(process.env.PORT) || 5177;
createApp({ root, webDir: path.join(root, 'web') }).listen(port, '127.0.0.1', () => {
  console.log(`STS2 Mod Studio: http://127.0.0.1:${port}`);
});
