// Parsers for Godot text resources and Spine-related formats found in the game PCK.

const stripRes = (p) => p.replace(/^res:\/\//, '');

export function parseImport(text) {
  const field = (k) => text.match(new RegExp(`^${k}="([^"]*)"`, 'm'))?.[1];
  const remap = text.match(/^path(?:\.[a-z0-9_]+)?="res:\/\/([^"]+)"/m)?.[1];
  if (!remap) throw new Error('No remap path in .import');
  return { remapPath: remap, importer: field('importer'), type: field('type') };
}

export function parseTresExtResources(text) {
  const out = [];
  for (const m of text.matchAll(/^\[ext_resource ([^\]]*)\]/gm)) {
    const type = m[1].match(/type="([^"]*)"/)?.[1];
    const p = m[1].match(/path="([^"]*)"/)?.[1];
    if (p) out.push({ type, path: stripRes(p) });
  }
  return out;
}

export function parseSpatlas(buf) {
  return JSON.parse(buf.toString('utf8'));
}

export function encodeSpatlas(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8');
}

// Indices of lines that name an atlas page: the first non-empty line, and the first non-empty line after a blank line.
function pageLineIndices(lines) {
  const idx = [];
  let expectPage = true;
  lines.forEach((l, i) => {
    if (l.trim() === '') { expectPage = true; return; }
    if (expectPage) { idx.push(i); expectPage = false; }
  });
  return idx;
}

export function atlasPages(atlasText) {
  const lines = atlasText.split('\n');
  return pageLineIndices(lines).map((i) => lines[i].trim());
}

export function renameAtlasPages(atlasText, newNames) {
  const lines = atlasText.split('\n');
  const idx = pageLineIndices(lines);
  if (newNames.length !== idx.length) throw new Error(`Atlas has ${idx.length} pages, got ${newNames.length} names`);
  idx.forEach((i, n) => { lines[i] = newNames[n]; });
  return lines.join('\n');
}

export function skelVersion(buf) {
  let p = 8; // 64-bit hash
  let len = 0, shift = 0, b;
  do { b = buf[p++]; len |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80 && shift < 35);
  if (len === 0) return '';
  return buf.subarray(p, p + len - 1).toString('utf8');
}

export function assertSkel42(buf) {
  let v = '';
  try {
    if (buf[0] !== 0x7b /* "{" = JSON skeleton */) v = skelVersion(buf);
  } catch { v = ''; }
  if (!/^4\.2\.\d+$/.test(v)) {
    throw new Error(`Spine 4.2 바이너리 .skel만 지원합니다 (읽은 버전: ${v || '알 수 없음/JSON'})`);
  }
  return v;
}

export function sceneRefs(tscnText) {
  const uniq = (re) => [...new Set([...tscnText.matchAll(re)].map((m) => m[1]))];
  return { bones: uniq(/^bone_name = "([^"]*)"/gm), slots: uniq(/^slot_name = "([^"]*)"/gm) };
}
