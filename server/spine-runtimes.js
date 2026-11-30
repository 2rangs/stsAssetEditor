// Official Spine runtimes (spine-core) for reading skeletons of several editor versions in Node.
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PACKAGES = { '4.0': 'spine-core-40', '4.1': 'spine-core-41', '4.2': '@esotericsoftware/spine-core' };
const cache = new Map();

export const SUPPORTED_INPUT = ['4.0', '4.1', '4.2'];

// Returns the `spine` namespace of the given major.minor runtime. Uses the IIFE build in a VM context so the
// 4.0 package (which lacks "type": "module") loads the same way as the others.
export function loadRuntime(version) {
  if (!PACKAGES[version]) throw new Error(`지원하지 않는 Spine 버전입니다: ${version}`);
  if (!cache.has(version)) {
    const file = require.resolve(`${PACKAGES[version]}/dist/iife/spine-core.js`);
    const ctx = { console, Math, Date, Float32Array, Int16Array, Uint8Array, Int32Array, Array, Object, Error, TextDecoder, performance: { now: () => Date.now() } };
    vm.createContext(ctx);
    vm.runInContext(`${fs.readFileSync(file, 'utf8')};this.__spine = spine;`, ctx, { filename: file });
    cache.set(version, ctx.__spine);
  }
  return cache.get(version);
}

// Atlas whose pages have a stub texture: enough for attachment loading without images.
export function atlasForData(S, atlasText) {
  const atlas = new S.TextureAtlas(atlasText);
  const tex = (page) => ({ setFilters() {}, setWraps() {}, dispose() {}, getImage: () => ({ width: page.width, height: page.height }) });
  for (const page of atlas.pages) page.setTexture(tex(page));
  return atlas;
}

// Read skeleton data from binary (.skel) or JSON with the runtime of `version`.
// `scale` uses the runtime's own load-time scaling (bone positions, lengths, attachment sizes, vertices,
// translate keys, deforms...), the same thing Spine does for "scale on import".
export function readSkeleton(version, skel, atlasText, scale = 1) {
  const S = loadRuntime(version);
  const loader = new S.AtlasAttachmentLoader(atlasForData(S, atlasText));
  const reader = skel[0] === 0x7b ? new S.SkeletonJson(loader) : new S.SkeletonBinary(loader);
  reader.scale = scale;
  return skel[0] === 0x7b ? reader.readSkeletonData(skel.toString('utf8')) : reader.readSkeletonData(new Uint8Array(skel));
}
