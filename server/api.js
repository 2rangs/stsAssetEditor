// HTTP API + static UI. No dependencies (node:http).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { effectivePaths, loadConfig, saveConfig, scanModLog } from './config.js';
import { openPck, readPckFile } from './pck.js';
import { buildCatalog, resolveImported, readAtlasText } from './catalog.js';
import { ctexToBrowserImage } from './ctex.js';
import { sceneRefs } from './godot.js';
import { createProjectStore } from './projects.js';
import { readSkeleton } from './spine-runtimes.js';
import { generateImages, DEFAULT_ENDPOINT, DEFAULT_MODEL } from './novelai.js';
import { makeClaude, suggestJoints, writeAnimation, DEFAULT_CLAUDE_MODEL } from './claude.js';
import { buildModPck, installMod, uninstallMod, MARKER } from './modbuild.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
const MAX_BODY = 200 * 1024 * 1024;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export function createApp({ root, webDir, pathOpts, novelaiEndpoint = DEFAULT_ENDPOINT, claudeBaseURL } = {}) {
  const configFile = path.join(root, 'config.json');
  const cacheDir = path.join(root, 'cache');
  const store = createProjectStore(path.join(root, 'projects'));
  let gameState = null; // { pckPath, pck, catalog }

  // Paths plus AI settings; the NovelAI token itself is never sent back to the browser.
  const paths = async () => {
    const cfg = loadConfig(configFile);
    return {
      ...(await effectivePaths(configFile, pathOpts)),
      novelai: { tokenSet: !!cfg.novelaiToken, model: cfg.novelaiModel || DEFAULT_MODEL },
      claude: { keySet: !!cfg.anthropicApiKey, model: cfg.anthropicModel || DEFAULT_CLAUDE_MODEL },
    };
  };

  async function game() {
    const { pckPath, pckExists } = await paths();
    if (!pckExists) throw new HttpError(409, '게임 .pck 경로가 설정되지 않았거나 파일이 없습니다. 설정 화면에서 경로를 확인하세요.');
    if (gameState?.pckPath !== pckPath) {
      const pck = await openPck(pckPath);
      gameState = { pckPath, pck, catalog: await buildCatalog(pck, cacheDir) };
    }
    return gameState;
  }

  async function asset(id) {
    const g = await game();
    const a = g.catalog.find((x) => x.id === id);
    if (!a) throw new HttpError(404, `에셋 없음: ${id}`);
    return { g, a };
  }

  async function sendOrig(res, id, file) {
    const { g, a } = await asset(id);
    if (file === path.posix.basename(a.skelPath)) {
      return send(res, 200, await readPckFile(g.pck, await resolveImported(g.pck, a.skelPath)), 'application/octet-stream');
    }
    if (file === path.posix.basename(a.atlasPath)) {
      return send(res, 200, Buffer.from(await readAtlasText(g.pck, a.atlasPath)), 'text/plain; charset=utf-8');
    }
    const page = a.pages.find((p) => path.posix.basename(p) === file);
    if (!page) throw new HttpError(404, `파일 없음: ${file}`);
    const img = await ctexToBrowserImage(await readPckFile(g.pck, await resolveImported(g.pck, page)), cacheDir);
    return send(res, 200, img.data, img.mime, { 'cache-control': 'max-age=86400' });
  }

  // The original asset's animations (name, duration, events) — what the game will ask the replacement for.
  const gameCache = new Map();
  async function gameInfo(id) {
    if (gameCache.has(id)) return gameCache.get(id);
    const { g, a } = await asset(id);
    const skel = await readPckFile(g.pck, await resolveImported(g.pck, a.skelPath));
    const d = readSkeleton('4.2', skel, await readAtlasText(g.pck, a.atlasPath));
    const info = {
      animations: d.animations.map((an) => ({
        name: an.name, duration: an.duration,
        events: (an.timelines.find((t) => t.events)?.events || []).map((e) => ({ name: e.data.name, time: e.time, int: e.intValue, float: e.floatValue, string: e.stringValue, volume: e.volume, balance: e.balance })),
      })),
      eventDefs: d.events.map((e) => ({ name: e.name, int: e.intValue, float: e.floatValue, string: e.stringValue, audioPath: e.audioPath, volume: e.volume, balance: e.balance })),
    };
    gameCache.set(id, info);
    return info;
  }
  const gameInfoOrNull = (id) => gameInfo(id).catch(() => null);

  async function refs(id) {
    const { g, a } = await asset(id);
    const bones = new Set(), slots = new Set();
    for (const s of a.scenes) {
      const r = sceneRefs((await readPckFile(g.pck, s)).toString('utf8'));
      r.bones.forEach((b) => bones.add(b)); r.slots.forEach((x) => slots.add(x));
    }
    return { scenes: a.scenes, bones: [...bones], slots: [...slots] };
  }

  const buildDir = (id) => path.join(root, 'projects', id, 'build');
  const claude = (cfg) => makeClaude({ apiKey: cfg.anthropicApiKey, baseURL: claudeBaseURL });

  async function requireModsDir() {
    const { modsDir } = await paths();
    if (!modsDir) throw new HttpError(409, '모드 폴더 경로가 없습니다. 설정 화면에서 지정하세요.');
    return modsDir;
  }

  async function build(id) {
    const project = store.getProject(id);
    const ids = Object.keys(project.replacements);
    if (!ids.length) throw new HttpError(400, '교체본이 하나도 없습니다. 에셋 화면에서 교체본을 먼저 올리세요.');
    const g = await game();
    for (const aid of ids) await gameInfoOrNull(aid);
    const items = ids.map((aid) => {
      const asset = g.catalog.find((a) => a.id === aid);
      if (!asset) throw new HttpError(409, `현재 게임 버전에 없는 에셋입니다: ${aid}`);
      return { asset, repl: store.loadReplacement(id, aid, gameCache.get(aid) ?? null) };
    });
    const out = buildDir(id);
    fs.rmSync(out, { recursive: true, force: true });
    const r = await buildModPck(g.pck, project, items, out);
    return { fileCount: r.fileCount, replacements: ids.length, pckBytes: fs.statSync(r.pckPath).size };
  }

  async function route(req, res, parts) {
    const m = req.method;
    let [, api, a1, a2, a3, a4, a5] = parts; // '', 'api', ...
    // /api/projects/:p/replacements/:a/v/:version/:file → same file; the version only makes the URL unique.
    if (a1 === 'projects' && a3 === 'replacements' && a5 === 'v' && parts[8]) a5 = parts[8];
    if (api !== 'api') return serveStatic(res, webDir, parts.slice(1).join('/'));

    if (a1 === 'config') {
      if (!a2 && m === 'GET') return json(res, await paths());
      if (!a2 && m === 'PUT') {
        const body = await readJson(req);
        const cfg = loadConfig(configFile);
        for (const k of ['pckPath', 'modsDir', 'logPath', 'novelaiToken', 'novelaiModel', 'anthropicApiKey', 'anthropicModel']) if (k in body) cfg[k] = body[k] ? String(body[k]).trim() : undefined;
        saveConfig(configFile, cfg);
        gameState = null;
        return json(res, await paths());
      }
      if (a2 === 'create-mods-dir' && m === 'POST') {
        const p = await paths();
        if (!p.modsDir) throw new HttpError(409, '모드 폴더 경로가 없습니다');
        fs.mkdirSync(p.modsDir, { recursive: true });
        return json(res, await paths());
      }
    }
    if (a1 === 'ai' && a2 === 'joints' && m === 'POST') {
      const cfg = loadConfig(configFile);
      const b = await readJson(req);
      return json(res, await suggestJoints(claude(cfg), { imageB64: String(b.image), width: b.width, height: b.height, model: cfg.anthropicModel || undefined }));
    }
    if (a1 === 'ai' && a2 === 'generate' && m === 'POST') {
      const cfg = loadConfig(configFile);
      if (!cfg.novelaiToken) throw new HttpError(401, 'NovelAI API 토큰이 설정되지 않았습니다. 설정 화면에서 넣어 주세요.');
      const b = await readJson(req);
      const pngs = await generateImages({
        endpoint: novelaiEndpoint, token: cfg.novelaiToken, model: cfg.novelaiModel || DEFAULT_MODEL,
        prompt: String(b.prompt || ''), negative: String(b.negative || ''), width: b.width, height: b.height,
        seed: b.seed, samples: Math.min(4, Math.max(1, b.samples | 0 || 1)), image: b.image || undefined, strength: b.strength,
      });
      return json(res, { images: pngs.map((p) => p.toString('base64')) });
    }
    if (a1 === 'log' && m === 'GET') return json(res, { lines: await scanModLog((await paths()).logPath) });

    if (a1 === 'assets' && m === 'GET') {
      if (!a2) return json(res, (await game()).catalog);
      const id = a2;
      if (a3 === 'thumb') { const { a } = await asset(id); return sendOrig(res, id, path.posix.basename(a.pages[0])); }
      if (a3 === 'refs') return json(res, await refs(id));
      if (a3 === 'game') return json(res, await gameInfo(id));
      if (a3 === 'orig' && a4) return sendOrig(res, id, a4);
    }

    if (a1 === 'projects') {
      if (!a2 && m === 'GET') return json(res, store.listProjects());
      if (!a2 && m === 'POST') return json(res, store.createProject(await readJson(req)));
      if (a2 && !a3 && m === 'GET') return json(res, store.getProject(a2));
      if (a2 && !a3 && m === 'PUT') return json(res, store.updateProject(a2, await readJson(req)));
      if (a2 && a3 === 'build' && m === 'POST') return json(res, await build(a2));
      if (a2 && a3 === 'install' && m === 'POST') {
        const modsDir = await requireModsDir();
        const built = await build(a2);
        const dest = await installMod(buildDir(a2), modsDir, a2);
        return json(res, { ...built, installedTo: dest });
      }
      if (a2 && a3 === 'uninstall' && m === 'POST') {
        return json(res, { removed: await uninstallMod(await requireModsDir(), a2) });
      }
      if (a2 && a3 === 'status' && m === 'GET') {
        store.getProject(a2);
        const { modsDir } = await paths();
        const dir = modsDir && path.join(modsDir, a2);
        const installed = !!dir && fs.existsSync(path.join(dir, MARKER));
        const pckFile = path.join(buildDir(a2), `${a2}.pck`);
        return json(res, {
          modsDir, installed, installPath: installed ? dir : null,
          builtAt: fs.existsSync(pckFile) ? fs.statSync(pckFile).mtime.toISOString() : null,
        });
      }
      if (a2 && a3 === 'replacements' && a4) {
        if (!a5 && m === 'PUT') {
          const { files, basedOnOriginal } = await readJson(req);
          if (!Array.isArray(files)) throw new HttpError(400, 'files 배열이 필요합니다');
          return json(res, store.setReplacement(a2, a4, files.map((f) => ({ name: String(f.name), data: Buffer.from(String(f.b64), 'base64') })), { basedOnOriginal: !!basedOnOriginal }));
        }
        if (!a5 && m === 'DELETE') return json(res, store.removeReplacement(a2, a4));
        if (a5 === 'from-layers' && m === 'PUT') {
          const b = await readJson(req);
          return json(res, store.createFromLayers(a2, a4, {
            canvas: b.canvas, parts: b.parts, joints: b.joints, facing: b.facing,
            pages: (b.pages || []).map((pg) => ({ name: String(pg.name), data: Buffer.from(String(pg.b64 || ''), 'base64') })),
          }, await gameInfoOrNull(a4)));
        }
        if (a5 === 'from-puppet' && m === 'PUT') {
          const { image, joints, mask, facing } = await readJson(req);
          return json(res, store.createFromPuppet(a2, a4, { name: String(image?.name || 'character.png'), data: Buffer.from(String(image?.b64 || ''), 'base64') }, joints, mask, await gameInfoOrNull(a4), facing));
        }
        if (a5 === 'ai-animate' && m === 'POST') {
          const { animation, description, feedback } = await readJson(req);
          const cfg = loadConfig(configFile);
          const rep = store.getProject(a2).replacements[a4];
          if (!rep) throw new HttpError(404, '교체본이 없습니다');
          const info = store.boneInfo(a2, a4);
          const game = await gameInfoOrNull(a4);
          const g = game?.animations.find((x) => x.name === animation) ?? info.animations.find((x) => x.name === animation) ?? { name: animation, duration: 1.2, events: [] };
          const previous = feedback ? rep.customAnimations?.[animation]?.keys ?? null : null;
          const out = await writeAnimation(claude(cfg), {
            bones: info.bones, animation: { name: animation, duration: g.duration, events: (g.events || []).map((e) => ({ name: e.name, time: e.time })) },
            description: String(description || rep.customAnimations?.[animation]?.description || ''), previous, feedback: String(feedback || ''),
            facing: rep.facing || 'right', model: cfg.anthropicModel || undefined,
          });
          store.setCustomAnimation(a2, a4, animation, { description: description || rep.customAnimations?.[animation]?.description, summary: out.summary, keys: out.keys });
          return json(res, { summary: out.summary, keyCount: out.keys.length });
        }
        if (a5 === 'custom-animation' && m === 'PUT') {
          const { animation, spec } = await readJson(req);
          return json(res, { customAnimations: store.setCustomAnimation(a2, a4, String(animation), spec) });
        }
        if (a5 === 'from-images' && m === 'PUT') {
          const { images, assign } = await readJson(req);
          if (!Array.isArray(images)) throw new HttpError(400, 'images 배열이 필요합니다');
          return json(res, store.createFromImages(a2, a4, images.map((f) => ({ name: String(f.name), data: Buffer.from(String(f.b64), 'base64') })), assign || {}, await gameInfoOrNull(a4)));
        }
        if (a5 === 'motion' && m === 'PUT') {
          const { animation, points } = await readJson(req);
          try { return json(res, { motions: store.setMotionPath(a2, a4, String(animation), points) }); } catch (e) { throw e.status ? e : new HttpError(400, e.message); }
        }
        if (a5 === 'page' && m === 'PUT') {
          const { name, b64 } = await readJson(req);
          try { return json(res, store.replacePage(a2, a4, String(name), Buffer.from(String(b64), 'base64'))); } catch (e) { throw e.status ? e : new HttpError(400, e.message); }
        }
        if (a5 === 'effects' && m === 'PUT') {
          const { effects } = await readJson(req);
          try { return json(res, { effects: store.setEffectPoints(a2, a4, effects) }); } catch (e) { throw e.status ? e : new HttpError(400, e.message); }
        }
        if (a5 === 'scale' && m === 'PUT') {
          const { scale } = await readJson(req);
          try { return json(res, { scale: store.setScale(a2, a4, scale) }); } catch (e) { throw e.status ? e : new HttpError(400, e.message); }
        }
        if (a5 === 'animations' && m === 'GET') return json(res, store.getReplacementAnimations(a2, a4));
        if (a5 === 'animations' && m === 'PUT') {
          const { map } = await readJson(req);
          try { return json(res, { map: store.setAnimationMap(a2, a4, map) }); } catch (e) { throw e.status ? e : new HttpError(400, e.message); }
        }
        if (a5 && m === 'GET') {
          const data = store.readReplacementFile(a2, a4, a5, a5.endsWith('.skel') ? await gameInfoOrNull(a4) : null);
          const ext = path.extname(a5).toLowerCase();
          // no-store: pages change in place when a part is edited.
          return send(res, 200, data, ext === '.png' ? 'image/png' : ext === '.atlas' ? 'text/plain; charset=utf-8' : 'application/octet-stream', { 'cache-control': 'no-store' });
        }
      }
    }
    throw new HttpError(404, `없는 API: ${m} ${req.url}`);
  }

  return http.createServer(async (req, res) => {
    try {
      checkRequestOrigin(req);
      const url = new URL(req.url, 'http://x');
      const parts = url.pathname.split('/').map((s) => decodeURIComponent(s));
      await route(req, res, parts);
    } catch (e) {
      const status = e.status || (e.code === 'ENOENT' ? 404 : 500);
      if (status >= 500) console.error(e);
      if (!res.headersSent) json(res, { error: e.message }, status);
      else res.end();
    }
  });
}

// Only this machine's own pages may talk to the server: blocks DNS rebinding (Host) and CSRF (Origin, JSON-only mutations).
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
function checkRequestOrigin(req) {
  const host = req.headers.host || '';
  if (!LOCAL_HOST.test(host)) throw new HttpError(403, '이 서버는 이 컴퓨터의 브라우저에서만 쓸 수 있습니다');
  const origin = req.headers.origin;
  if (origin && origin !== `http://${host}`) throw new HttpError(403, '다른 사이트에서 온 요청은 받지 않습니다');
  if (req.method !== 'GET' && req.url.startsWith('/api/') && !/^application\/json\b/.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, '요청 형식은 application/json 이어야 합니다');
  }
}

function send(res, status, data, type, headers = {}) {
  res.writeHead(status, { 'content-type': type, 'content-length': data.length, ...headers });
  res.end(data);
}
function json(res, obj, status = 200) {
  send(res, status, Buffer.from(JSON.stringify(obj)), 'application/json; charset=utf-8');
}
async function readJson(req) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new HttpError(413, '업로드가 너무 큽니다'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'JSON 형식이 아닙니다'); }
}
function serveStatic(res, webDir, rel) {
  const file = path.resolve(webDir, rel || 'index.html');
  if (!file.startsWith(path.resolve(webDir) + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    throw new HttpError(404, '파일 없음');
  }
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}
