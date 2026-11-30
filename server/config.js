// Game path detection (macOS / Windows / Linux), config persistence, log scan.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const APP_ID = '2868840';
const run = promisify(execFile);
const exists = (p) => !!p && fs.existsSync(p);

export function parseLibraryFolders(text) {
  return [...text.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\\\/g, '\\'));
}

async function readWindowsSteamPath() {
  try {
    const { stdout } = await run('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath']);
    const m = stdout.match(/SteamPath\s+REG_SZ\s+(.+)/);
    return m ? path.normalize(m[1].trim()) : null;
  } catch { return null; }
}

function steamRootCandidates(platform, home, env, registryPath) {
  if (platform === 'darwin') return [path.join(home, 'Library/Application Support/Steam')];
  if (platform === 'win32') {
    return [
      registryPath,
      env['ProgramFiles(x86)'] && path.join(env['ProgramFiles(x86)'], 'Steam'),
      env.ProgramFiles && path.join(env.ProgramFiles, 'Steam'),
      'C:\\Program Files (x86)\\Steam',
    ].filter(Boolean);
  }
  return [path.join(home, '.steam/steam'), path.join(home, '.local/share/Steam')];
}

function userDataDir(platform, home, env) {
  if (platform === 'darwin') return path.join(home, 'Library/Application Support/SlayTheSpire2');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData/Roaming'), 'SlayTheSpire2');
  return path.join(home, '.local/share/SlayTheSpire2');
}

function firstPck(dir) {
  if (!exists(dir)) return null;
  const pcks = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.pck')).sort();
  return pcks.length ? path.join(dir, pcks[0]) : null;
}

function readVersion(...dirs) {
  for (const d of dirs) {
    const f = d && path.join(d, 'release_info.json');
    if (exists(f)) {
      try { return String(JSON.parse(fs.readFileSync(f, 'utf8')).version || '').replace(/^v/, '') || null; } catch { /* ignore */ }
    }
  }
  return null;
}

// Where the game binary, pck and mods folder live inside an install dir.
function gameLayout(platform, installDir) {
  if (platform === 'darwin') {
    const app = exists(installDir) && fs.readdirSync(installDir).find((f) => f.endsWith('.app'));
    if (!app) return { exeDir: null, resDir: null };
    const contents = path.join(installDir, app, 'Contents');
    return { exeDir: path.join(contents, 'MacOS'), resDir: path.join(contents, 'Resources') };
  }
  return { exeDir: installDir, resDir: installDir };
}

export async function detectPaths({ platform = process.platform, home = os.homedir(), env = process.env, readRegistry = readWindowsSteamPath } = {}) {
  const problems = [];
  const registryPath = platform === 'win32' ? await readRegistry() : null;
  const roots = [...new Set(steamRootCandidates(platform, home, env, registryPath))].filter((r) => exists(path.join(r, 'steamapps')));
  const steamRoot = roots[0] ?? null;
  if (!steamRoot) problems.push('Steam 설치 폴더를 찾지 못했습니다');

  const libraries = new Set(roots);
  for (const r of roots) {
    const vdf = path.join(r, 'steamapps/libraryfolders.vdf');
    if (exists(vdf)) parseLibraryFolders(fs.readFileSync(vdf, 'utf8')).forEach((l) => libraries.add(l));
  }

  let installDir = null;
  for (const lib of libraries) {
    const acf = path.join(lib, 'steamapps', `appmanifest_${APP_ID}.acf`);
    if (!exists(acf)) continue;
    const dirName = fs.readFileSync(acf, 'utf8').match(/"installdir"\s+"([^"]+)"/)?.[1];
    const dir = dirName && path.join(lib, 'steamapps/common', dirName);
    if (exists(dir)) { installDir = dir; break; }
  }
  if (steamRoot && !installDir) problems.push('Steam 라이브러리에서 Slay the Spire 2 설치를 찾지 못했습니다');

  const { exeDir, resDir } = installDir ? gameLayout(platform, installDir) : {};
  const pckPath = resDir ? firstPck(resDir) : null;
  if (installDir && !pckPath) problems.push('게임 .pck 파일을 찾지 못했습니다');
  const modsDir = exeDir ? path.join(exeDir, 'mods') : null;
  const dataDir = userDataDir(platform, home, env);

  return {
    platform,
    steamRoot,
    installDir,
    pckPath,
    gameVersion: installDir ? readVersion(resDir, exeDir) : null,
    modsDir,
    modsDirExists: exists(modsDir),
    logPath: path.join(dataDir, 'logs/godot.log'),
    problems,
  };
}

export function loadConfig(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

export function saveConfig(file, cfg) {
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
}

// Detected paths, with user overrides (non-empty values in the config file) on top.
export async function effectivePaths(configFile, opts) {
  const detected = await detectPaths(opts);
  const saved = loadConfig(configFile);
  const merged = { ...detected };
  for (const k of ['pckPath', 'modsDir', 'logPath']) if (saved[k]) merged[k] = saved[k];
  merged.modsDirExists = exists(merged.modsDir);
  merged.pckExists = exists(merged.pckPath);
  merged.overrides = Object.fromEntries(['pckPath', 'modsDir', 'logPath'].filter((k) => saved[k]).map((k) => [k, saved[k]]));
  merged.detected = { pckPath: detected.pckPath, modsDir: detected.modsDir, logPath: detected.logPath };
  return merged;
}

export function assertInside(dir, target) {
  const rel = path.relative(path.resolve(dir), path.resolve(target));
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${target} 는 ${dir} 밖입니다`);
}

export async function scanModLog(logPath) {
  if (!exists(logPath)) return [];
  return fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter((l) => /\bmods?\b|PCK|manifest|MODDED/.test(l));
}
