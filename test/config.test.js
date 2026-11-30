import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectPaths, parseLibraryFolders, assertInside, scanModLog } from '../server/config.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-'));
const put = (p, data = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); };
const ACF = '"AppState"\n{\n\t"appid"\t\t"2868840"\n\t"installdir"\t\t"Slay the Spire 2"\n}\n';
const vdf = (...libs) => `"libraryfolders"\n{\n${libs.map((l, i) => `\t"${i}"\n\t{\n\t\t"path"\t\t"${l.replace(/\\/g, '\\\\')}"\n\t}\n`).join('')}}\n`;

test('parseLibraryFolders unescapes windows paths', () => {
  assert.deepEqual(parseLibraryFolders(vdf('C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary')), ['C:\\Program Files (x86)\\Steam', 'D:\\SteamLibrary']);
});

test('detects mac install', async () => {
  const home = tmp();
  const steam = path.join(home, 'Library/Application Support/Steam');
  const game = path.join(steam, 'steamapps/common/Slay the Spire 2');
  put(path.join(steam, 'steamapps/libraryfolders.vdf'), vdf(steam));
  put(path.join(steam, 'steamapps/appmanifest_2868840.acf'), ACF);
  put(path.join(game, 'SlayTheSpire2.app/Contents/Resources/Slay the Spire 2.pck'));
  put(path.join(game, 'SlayTheSpire2.app/Contents/Resources/release_info.json'), '{"version":"v0.111.1"}');
  fs.mkdirSync(path.join(game, 'SlayTheSpire2.app/Contents/MacOS'), { recursive: true });
  const r = await detectPaths({ platform: 'darwin', home, env: {} });
  assert.equal(r.installDir, game);
  assert.equal(r.pckPath, path.join(game, 'SlayTheSpire2.app/Contents/Resources/Slay the Spire 2.pck'));
  assert.equal(r.gameVersion, '0.111.1');
  assert.equal(r.modsDir, path.join(game, 'SlayTheSpire2.app/Contents/MacOS/mods'));
  assert.equal(r.modsDirExists, false);
  assert.equal(r.logPath, path.join(home, 'Library/Application Support/SlayTheSpire2/logs/godot.log'));
});

test('detects windows install in a secondary library', async () => {
  const root = tmp();
  const steam = path.join(root, 'Program Files (x86)', 'Steam');
  const lib2 = path.join(root, 'SteamLibrary');
  const game = path.join(lib2, 'steamapps/common/Slay the Spire 2');
  put(path.join(steam, 'steamapps/libraryfolders.vdf'), vdf(steam, lib2));
  put(path.join(lib2, 'steamapps/appmanifest_2868840.acf'), ACF);
  put(path.join(game, 'SlayTheSpire2.exe'));
  put(path.join(game, 'SlayTheSpire2.pck'));
  put(path.join(game, 'release_info.json'), '{"version":"v0.111.1"}');
  const appdata = path.join(root, 'AppData/Roaming');
  const r = await detectPaths({ platform: 'win32', home: root, env: { 'ProgramFiles(x86)': path.join(root, 'Program Files (x86)'), APPDATA: appdata }, readRegistry: async () => null });
  assert.equal(r.installDir, game);
  assert.equal(r.pckPath, path.join(game, 'SlayTheSpire2.pck'));
  assert.equal(r.gameVersion, '0.111.1');
  assert.equal(r.modsDir, path.join(game, 'mods'));
  assert.equal(r.logPath, path.join(appdata, 'SlayTheSpire2/logs/godot.log'));
});

test('windows registry steam path wins', async () => {
  const root = tmp();
  const steam = path.join(root, 'Games', 'Steam');
  put(path.join(steam, 'steamapps/libraryfolders.vdf'), vdf(steam));
  put(path.join(steam, 'steamapps/appmanifest_2868840.acf'), ACF);
  put(path.join(steam, 'steamapps/common/Slay the Spire 2/Slay the Spire 2.pck'));
  const r = await detectPaths({ platform: 'win32', home: root, env: {}, readRegistry: async () => steam });
  assert.equal(r.steamRoot, steam);
  assert.ok(r.pckPath.endsWith('Slay the Spire 2.pck'));
});

test('not installed returns nulls with reason', async () => {
  const r = await detectPaths({ platform: 'darwin', home: tmp(), env: {} });
  assert.equal(r.installDir, null);
  assert.match(r.problems.join(' '), /Steam/);
});

test('install refuses path outside modsDir', () => {
  assert.throws(() => assertInside('/x/mods', '/x/mods/../evil'));
  assert.doesNotThrow(() => assertInside('/x/mods', '/x/mods/a'));
});

test('scanModLog keeps mod lines of last session', async () => {
  const p = path.join(tmp(), 'godot.log');
  put(p, 'x\n[INFO] Found mod manifest file /a/manifest.json\n[INFO] Loading Godot PCK /a/a.pck\n[INFO] Loading locale\n[INFO]  --- RUNNING MODDED! --- Loaded 1 mods (1 total)\n');
  assert.deepEqual(await scanModLog(p), ['[INFO] Found mod manifest file /a/manifest.json', '[INFO] Loading Godot PCK /a/a.pck', '[INFO]  --- RUNNING MODDED! --- Loaded 1 mods (1 total)']);
});
