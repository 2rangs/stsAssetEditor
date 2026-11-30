# STS2 Mod Studio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local web tool that swaps Slay the Spire 2 character/monster Spine animations with user-made Spine 4.2 files, previews original vs replacement side by side, and builds/installs a game mod (`manifest.json` + `.pck`).

**Architecture:** A dependency-free Node 18 server (`node:http`, ESM) reads the game's 1.9 GB PCK by offset, decodes Godot import artifacts, stores mod projects on disk, and writes mod PCKs. A vanilla-JS browser UI talks to a JSON API and renders skeletons with the vendored Spine 4.2 web player. Milestone 1 is a scripted smoke test that the user verifies in-game before any UI work.

**Tech Stack:** Node 18.20 (ESM, `node:test`, `node:zlib`, `node:crypto`), macOS `sips` for DXT/BC7 decode, `@esotericsoftware/spine-player@~4.2` (vendored once via npm), vanilla HTML/CSS/JS.

**Spec:** `docs/2026-11-30-sts2-mod-studio-design.md`

## Global Constraints

- Game files outside the mod folder are read-only. Never write to `Slay the Spire 2.pck`, the `.app` bundle (except `Contents/MacOS/mods/<our mod>/`), or `~/Library/Application Support/SlayTheSpire2/` (save data; logs are read only).
- PCK format: Godot PCK v3 — header `GDPC`, `pack_version=3`, engine `4.5.1`, `flags` bit 2 (`REL_FILEBASE`), `u64 file_base`, `u64 dir_offset`, 16×u32 reserved; directory = `u32 count`, then per file `u32 path_len` (padded to 4), path, `u64 offset`, `u64 size`, `16B md5`, `u32 flags`. Paths in the index have no `res://` prefix.
- Spine: replacement `.skel` must be binary and its header version must start with `4.2.`.
- ctex we write: `GST2`, version 1, `data_format = 1 (PNG)`, `mipmaps = 0`, image `format = 5 (RGBA8)`, then `u32 size` + PNG bytes.
- manifest: `{ "id", "name", "author", "description", "version", "has_pck": true, "has_dll": false, "dependencies": [], "affects_gameplay": false, "min_game_version": "0.111.1" }`.
- Install layout: `<modsDir>/<id>/manifest.json`, `<modsDir>/<id>/<id>.pck`, `<modsDir>/<id>/.sts2-mod-studio` (marker). Uninstall deletes a folder only if the marker exists.
- Default mods dir: `<install>/SlayTheSpire2.app/Contents/MacOS/mods` (unverified until Task 5).
- No runtime npm dependencies on the server. The only npm package is the Spine player, copied into `web/vendor/`.
- UI text in Korean.

## Review Focus

- Replacement atlas with a different page count than the original → extra pages get new `.import` + ctex; fewer pages leave originals untouched (Task 4 test `extra and fewer pages`).
- User uploads Spine JSON or a 4.1/3.8 `.skel` → rejected with a clear error, never packed (Task 3 test `rejects non-4.2 skel`).
- Asset folders whose skel name differs from the folder (`axebot/axe_bot.skel`, `decimillipede/decimillipede1..3.skel`) → each `_skel_data.tres` is its own asset, ids stay unique (Task 3 test `catalog handles multi-skeleton folders`).
- Mods dir does not exist / not writable → settings page shows it and offers "create"; build never writes elsewhere (Task 6 test `install refuses path outside modsDir`).
- Uninstall on a folder the tool did not create → refused (Task 4 test `uninstall requires marker`).

---

## File Structure

```
sts2-mod-studio/
  package.json                 "type":"module", scripts: start, test, vendor
  server/
    pck.js                     PCK v3 read index / read file / write
    ctex.js                    ctex header parse, decode for preview, PNG→ctex
    png.js                     PNG IHDR read, solid-color PNG encode (smoke test)
    godot.js                   .import remap, .tres ext_resource, .spatlas, atlas text, tscn bone/slot refs, skel version
    catalog.js                 Spine asset catalog from PCK index
    modbuild.js                build mod file list, write manifest+pck, install/uninstall
    config.js                  path detection, config.json load/save, log scan
    projects.js                mod project storage (projects/<id>/project.json + uploads)
    api.js                     HTTP routes
    index.js                   server entry (port 5177)
  scripts/smoke.js             milestone-1 smoke mods
  scripts/vendor.js            copies spine-player dist into web/vendor
  web/ index.html app.js style.css views/{settings,browser,editor,mod}.js vendor/
  test/ *.test.js  fixtures/
```

---

### Task 1: PCK read/write

**Files:**
- Create: `package.json`, `server/pck.js`, `test/pck.test.js`

**Interfaces:**
- Produces:
  - `openPck(path: string): Promise<Pck>`; `Pck = { path, fileBase: bigint, entries: Map<string,{offset:bigint,size:number,md5:Buffer}>, version:{major,minor,patch} }`
  - `readPckFile(pck: Pck, relPath: string): Promise<Buffer>` (throws `ENOENT`-coded Error if missing)
  - `writePck(outPath: string, files: Array<{path:string,data:Buffer}>, engine={major:4,minor:5,patch:1}): Promise<void>` — writes flags=2, md5 per file, 16-byte–aligned data.

- [ ] **Step 1:** `git init`, create `package.json` (`"type":"module"`, `"test":"node --test test/"`, `"start":"node server/index.js"`), `.gitignore` (`config.json`, `projects/`, `cache/`, `node_modules/`).
- [ ] **Step 2: Write failing tests** in `test/pck.test.js`:
  - `round trip`: `writePck(tmp, [{path:'a/b.txt',data:Buffer.from('hi')},{path:'.godot/imported/x.ctex',data:Buffer.alloc(1000,7)}])` → `openPck` has 2 entries, `version` = `{4,5,1}`, `readPckFile(...,'a/b.txt')` equals `'hi'`, md5 of entry equals `crypto md5('hi')`.
  - `reads real game index` (skipped unless env `STS2_PCK` set): entries.size === 12451 and `entries.has('animations/characters/ironclad/ironclad.skel.import')`.
- [ ] **Step 3:** Run `npm test` → FAIL (module missing).
- [ ] **Step 4:** Implement `server/pck.js` with `fs.promises.open` + positional reads (never read the whole file). Path length on write is padded with `\0` to a multiple of 4.
- [ ] **Step 5:** `npm test` → PASS; `STS2_PCK="$HOME/Library/Application Support/Steam/steamapps/common/Slay the Spire 2/SlayTheSpire2.app/Contents/Resources/Slay the Spire 2.pck" npm test` → PASS.
- [ ] **Step 6:** Commit `feat: PCK v3 reader/writer`.

### Task 2: ctex + PNG helpers

**Files:**
- Create: `server/ctex.js`, `server/png.js`, `test/ctex.test.js`

**Interfaces:**
- Produces:
  - `parseCtex(buf: Buffer): { width, height, origWidth, origHeight, flags, dataFormat: 0|1|2, imageFormat: number, mipmaps, payloadOffset }` — offsets: `GST2`@0, version@4, origW@8, origH@12, flags@16, dataFormat@0x24, padded w/h as u16@0x28/0x2a, mipmaps@0x2c, imageFormat@0x30, payload@0x34.
  - `ctexToBrowserImage(buf: Buffer, cacheDir: string): Promise<{mime:string,data:Buffer}>` — dataFormat 2 → `image/webp` payload after its u32 size; 1 → `image/png`; 0 with imageFormat 17/18/19 (DXT1/3/5) or 22 (BC7) → wrap in DDS (DX10 header for BC7, DXGI 98), `sips -s format png`, crop to orig size, cache by sha1.
  - `pngToCtex(png: Buffer, template?: Buffer): Buffer` — header per Global Constraints; copies `flags` from template if given, else `0x0d000000`.
  - `pngSize(png: Buffer): {width,height}`; `solidPng(w,h,[r,g,b,a]): Buffer` (zlib, filter 0 rows).
- [ ] **Step 1: Failing tests:** `pngToCtex(solidPng(10,7,[255,0,255,255]))` parses to `{width:10,height:7,origWidth:10,origHeight:7,dataFormat:1,imageFormat:5,mipmaps:0}` and `ctexToBrowserImage` returns `image/png` whose `pngSize` is 10×7; `parseCtex` on fixture `test/fixtures/webp_header.bin` (first 0x40 bytes of Ironclad's `ironclad.png-….ctex`, committed) gives `origWidth 1329, origHeight 269, dataFormat 2`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement both modules.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Commit `feat: ctex and png helpers`.

### Task 3: Godot text formats + asset catalog

**Files:**
- Create: `server/godot.js`, `server/catalog.js`, `test/godot.test.js`, `test/catalog.test.js`, `test/fixtures/` (ironclad `.import`, `_skel_data.tres`, `.spatlas`, `ironclad.tscn`, first 64 bytes of `ironclad.skel`)

**Interfaces:**
- Produces (`godot.js`):
  - `parseImport(text): { remapPath: string /* no res:// */, importer: string, type: string }`
  - `parseTresExtResources(text): Array<{type,path /* no res:// */}>`
  - `parseSpatlas(buf): {atlas_data:string, normal_texture_prefix, specular_texture_prefix, source_path}`; `encodeSpatlas(obj): Buffer` (JSON, same key order)
  - `atlasPages(atlasText): string[]` (page = line after a blank line or first line, ending in `.png`)
  - `renameAtlasPages(atlasText, newNames: string[]): string` (replaces page lines in order)
  - `skelVersion(buf): string` (skip 8-byte hash, read varint length, string of length-1)
  - `sceneRefs(tscnText): {bones:string[], slots:string[]}` (from `bone_name = "…"`, `slot_name = "…"`)
- Produces (`catalog.js`):
  - `buildCatalog(pck): Promise<Asset[]>`; `Asset = { id /* skel_data.tres path */, category /* characters|character_select|rest_site|merchant|monsters */, folder, name /* skel basename */, skelPath, atlasPath, pages: string[] /* res paths of page pngs */, scenes: string[] }` — one Asset per `_skel_data.tres` under `animations/{those five}/`; `scenes` = `.tscn` files under `scenes/` whose text contains `res://<id>` (scan once, cache to `cache/catalog.json` keyed by pck size+mtime).
  - `resolveImported(pck, resPath): Promise<string>` — reads `<resPath>.import`, returns `remapPath`.
- [ ] **Step 1: Failing tests:** `skelVersion(fixture) === '4.2.43'`; `rejects non-4.2 skel`: helper `assertSkel42(buf)` throws `'Spine 4.2 바이너리 .skel만 지원합니다'` for a buffer whose version is `4.1.20` and for a buffer starting with `{` (JSON); `atlasPages(ironclad atlas)` equals `['ironclad.png','ironclad_2.png','ironclad_3.png','ironclad_4.png']`; `renameAtlasPages` round-trip; `sceneRefs(ironclad.tscn).bones` includes `'spark_attach'`; `parseImport` of ironclad png import gives remap `.godot/imported/ironclad.png-6e6d5a4e090068602492d98e503b50b1.ctex`.
- [ ] **Step 2:** `catalog handles multi-skeleton folders` (env-gated real PCK): catalog contains ids for `animations/monsters/decimillipede/` with 3+ distinct skelPaths, contains `animations/monsters/axebot/…` with `name 'axe_bot'`, total monsters ≥ 100, ironclad asset has 4 pages and `scenes` includes `scenes/creature_visuals/ironclad.tscn`.
- [ ] **Step 3:** `npm test` → FAIL; implement; `npm test` (with and without `STS2_PCK`) → PASS.
- [ ] **Step 4:** Commit `feat: godot formats and spine asset catalog`.

### Task 4: Mod build, install, uninstall

**Files:**
- Create: `server/modbuild.js`, `test/modbuild.test.js`

**Interfaces:**
- Consumes: Task 1–3.
- Produces:
  - `buildReplacementFiles(pck, asset: Asset, repl: {skel:Buffer, atlasText:string, pages:Buffer[] /* in atlas order */}): Promise<Array<{path,data}>>`
    1. `skel` → `resolveImported(asset.skelPath)` path, bytes as is.
    2. atlas → original spatlas JSON with `atlas_data = renameAtlasPages(atlasText, names)` where `names[i]` = basename of `asset.pages[i]`, and for `i ≥ asset.pages.length` → `<atlasBase>_<i+1>.png`.
    3. page i < original count → `resolveImported(asset.pages[i])` path, `pngToCtex(page, originalCtex)`.
    4. page i ≥ original count → new `<folder>/<name>.png.import` text (copy of page 0's `.import` with `path=` set to `res://.godot/imported/<name>.png-<md5(resPath)>.ctex` and new uid line removed) + that ctex.
  - `buildModPck(pck, project, outDir): Promise<{manifestPath, pckPath, fileCount}>` — merges all replacements, writes `manifest.json` (Global Constraints) and `<id>.pck`.
  - `installMod(buildDir, modsDir, id)`, `uninstallMod(modsDir, id)` — marker rules from Global Constraints.
- [ ] **Step 1: Failing tests** (env-gated real PCK, ironclad asset):
  - `same page count`: 4 PNG pages → output paths are exactly the 3 remapped imports (skel, atlas) + 4 ctex paths, all starting `.godot/imported/`, and spatlas JSON `atlas_data` page names equal original names.
  - `extra and fewer pages`: 5 pages → includes `animations/characters/ironclad/ironclad_5.png.import`; 2 pages → only 2 ctex outputs.
  - `uninstall requires marker`: `uninstallMod` on a folder without `.sts2-mod-studio` throws and leaves it.
  - manifest JSON equals Global Constraints shape with given id/name.
- [ ] **Step 2:** `npm test` → FAIL; implement; → PASS.
- [ ] **Step 3:** Commit `feat: mod build and install`.

### Task 5: Milestone-1 smoke test (user verifies in game) — GATE

**Files:**
- Create: `scripts/smoke.js`

- [ ] **Step 1:** `node scripts/smoke.js a` builds mod `sts2studio_smoke_a`: Ironclad page 1 replaced by `solidPng(1329,269,[255,0,255,255])` (other pages untouched, skel/atlas untouched — use only step 3 of `buildReplacementFiles`) and installs to default modsDir. `node scripts/smoke.js b` builds `sts2studio_smoke_b`: Ironclad's own original skel + atlas + 4 decoded pages (via `ctexToBrowserImage` → PNG through `sips` if webp) re-packed by the full `buildReplacementFiles` pipeline. `node scripts/smoke.js clean` uninstalls both. Script prints the log lines to look for.
- [ ] **Step 2:** Install `a` only. Ask the user to launch the game, start an Ironclad combat, and report. Then `node scripts/smoke.js log` prints `godot.log` lines matching `mod|PCK|manifest|ERROR`.
  Expected: log shows `Found mod manifest file …sts2studio_smoke_a…` and `Loading Godot PCK`; Ironclad body parts render magenta.
- [ ] **Step 3:** Clean, install `b`, user launches. Expected: Ironclad looks and animates exactly like vanilla; no errors.
- [ ] **Step 4:** If any expectation fails, stop and investigate (folder path, pck filename, override behavior, PNG ctex) before Task 6; record the confirmed facts in the design doc's "확인 안 된 가정" section (mark A1–A4 confirmed/changed). Commit `chore: smoke test + confirmed loader facts`.

### Task 6: Config, path detection, server, settings page

**Files:**
- Create: `server/config.js`, `server/api.js`, `server/index.js`, `web/index.html`, `web/app.js`, `web/style.css`, `web/views/settings.js`, `test/config.test.js`

**Interfaces:**
- Produces:
  - `detectPaths(home=os.homedir()): Promise<{steamApps, installDir, pckPath, gameVersion, modsDir, modsDirExists, logPath}>` — reads `libraryfolders.vdf` for extra libraries, finds `appmanifest_2868840.acf`, `release_info.json` `version`.
  - `loadConfig()/saveConfig(cfg)` → `config.json` at project root.
  - `scanModLog(logPath): Promise<string[]>` — lines matching `/mod|PCK|manifest/i` from the last session.
  - `assertInside(dir, target)` — throws if `path.resolve(target)` is not under `dir`.
  - HTTP: `GET /api/config`, `PUT /api/config`, `POST /api/config/create-mods-dir`, `GET /api/log`. Static files from `web/`. Port 5177, bind `127.0.0.1`.
- [ ] **Step 1: Failing tests:** `detectPaths` against a temp fake home with `Library/Application Support/Steam/steamapps/appmanifest_2868840.acf` + install tree returns the expected `pckPath` and `gameVersion '0.111.1'`; `install refuses path outside modsDir`: `assertInside('/x/mods','/x/mods/../evil')` throws.
- [ ] **Step 2:** Implement; `npm test` → PASS.
- [ ] **Step 3:** Settings view: shows each path with ✔/✖, editable inputs, "모드 폴더 만들기" button when missing, "게임 로그 확인" showing `scanModLog` output, "확인됨/확인 안 됨" badge for modsDir based on Task 5 result stored in config (`modsDirVerified`).
- [ ] **Step 4:** `npm start`, open `http://127.0.0.1:5177` in the browser pane, confirm detected paths match this machine. Commit `feat: server and settings page`.

### Task 7: Asset browser + original preview

**Files:**
- Create: `scripts/vendor.js`, `web/views/browser.js`, `web/views/editor.js` (original pane only), `web/vendor/` (generated)
- Modify: `server/api.js`, `package.json` (`"vendor"` script, devDependency `@esotericsoftware/spine-player@~4.2`)

**Interfaces:**
- Produces HTTP: `GET /api/assets` → `Asset[]` (+ `thumb` URL); `GET /api/assets/:id/orig/<file>` where `<file>` is the skel basename `.skel`, atlas basename `.atlas`, or a page png name — served from PCK via remap (pages through `ctexToBrowserImage`); `GET /api/assets/:id/thumb` → page 0 image. `:id` is `encodeURIComponent(asset.id)`.
- [ ] **Step 1:** `npm i -D @esotericsoftware/spine-player@~4.2 && npm run vendor` copies `dist/iife/spine-player.js` and `dist/spine-player.css` to `web/vendor/`.
- [ ] **Step 2:** Browser view: tabs 캐릭터(characters, character_select, rest_site, merchant) / 몬스터, search by name, grid of cards (thumb + name + category).
- [ ] **Step 3:** Editor view original pane: `new spine.SpinePlayer(el,{skeleton:'…/x.skel', atlas:'…/x.atlas', animation: first of ['idle_loop','idle'] present, premultipliedAlpha:false, showControls:false, backgroundColor:'#00000000'})`; animation dropdown lists `skeletonData.animations`; also lists events, bones referenced by scenes.
- [ ] **Step 4:** Verify in the browser pane: Ironclad and `architect` play `idle_loop`; switching to `attack` works; no console errors. Commit `feat: asset browser and original preview`.

### Task 8: Upload, validation, side-by-side preview

**Files:**
- Create: `server/projects.js`, `web/views/validate.js`, `test/projects.test.js`
- Modify: `server/api.js`, `web/views/editor.js`

**Interfaces:**
- Produces:
  - `projects.js`: `createProject({id,name,author,version,description})`, `getProject(id)`, `listProjects()`, `setReplacement(projectId, assetId, files: Array<{name,data}>)` (stores under `projects/<pid>/<encoded assetId>/`; validates server-side: exactly one `.skel` passing `assertSkel42`, one `.atlas`, PNGs whose names ⊇ `atlasPages(atlas)`; returns `{ok, errors[]}`), `removeReplacement(pid, assetId)`.
  - HTTP: `GET/POST /api/projects`, `PUT /api/projects/:pid/replacements/:assetId` (multipart or JSON base64 — builder's call), `DELETE …`, `GET /api/projects/:pid/replacements/:assetId/<file>`.
  - `validate.js` (browser): `compare(origPlayerData, newPlayerData, sceneRefs) → {errors:[], warnings:[], info:[]}` — warnings: missing animation names, missing scene-referenced bones/slots (강한 경고), missing event names, bounding box ratio > 2 or < 0.5; info: original bones missing in replacement.
- [ ] **Step 1: Failing test** `projects.test.js`: `setReplacement` with a 4.1 skel returns `ok:false` and error mentions `4.2`; with atlas referencing `a.png,b.png` but only `a.png` uploaded → `ok:false`, error names `b.png`; valid set → files exist on disk.
- [ ] **Step 2:** Implement; `npm test` → PASS.
- [ ] **Step 3:** Editor right pane: drop zone (multi-file), then second SpinePlayer on the replacement; both players share the animation dropdown and use the same viewport (`viewport: {x,y,width,height}` computed from the original's setup-pose bounds) so size differences are visible. Validation panel shows errors (red), warnings (amber), info (grey). "원본 zip 다운로드" button (`GET /api/assets/:id/orig.zip` — store-only zip writer in `server/zip.js`, skel+atlas+PNG pages).
- [ ] **Step 4:** Verify in browser pane by uploading Ironclad's own extracted files from `ironclad_extracted/animations/characters/ironclad/` as the replacement: zero errors/warnings, identical playback. Upload `architect` files onto Ironclad: warnings list missing slots `slash_mesh`/`eye_attach_slot` and animation differences. Commit `feat: upload, validation, side-by-side preview`.

### Task 9: Mod page — build, install, uninstall

**Files:**
- Create: `web/views/mod.js`
- Modify: `server/api.js`

**Interfaces:**
- Consumes: Task 4 `buildModPck`, `installMod`, `uninstallMod`; Task 8 projects.
- Produces HTTP: `POST /api/projects/:pid/build` → `{pckPath, fileCount}` (build dir `projects/<pid>/build/`), `POST /api/projects/:pid/install`, `POST /api/projects/:pid/uninstall`, all refusing when any replacement has errors.
- [ ] **Step 1:** Mod view: fields 모드 이름/ID(`[a-z0-9_]+`)/작성자/버전/설명, replacement table (asset name, 상태 ✔/⚠/✖, 제거), buttons 빌드 & 설치 / 제거, last build log, "게임 로그 확인" (reuses `/api/log`).
- [ ] **Step 2:** End-to-end check: project with Ironclad ← Ironclad's own extracted files, build & install, `node scripts/smoke.js log` after the user launches the game shows the mod loaded and Ironclad looks vanilla. Uninstall removes only that folder.
- [ ] **Step 3:** Commit `feat: mod build/install page`. Update `README.md` (start command, workflow in Korean).
