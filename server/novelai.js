// NovelAI image generation client (https://image.novelai.net/docs/index.html, POST /ai/generate-image).
// Auth: the user's Persistent API token (account settings) as a Bearer token. Response: a ZIP of PNGs.
// NovelAI's terms require every generation to be started by a person, so the UI sends one request per click.
import zlib from 'node:zlib';

export const DEFAULT_ENDPOINT = 'https://image.novelai.net';
export const DEFAULT_MODEL = 'nai-diffusion-4-5-full';
const round64 = (v) => Math.max(64, Math.round((v || 1024) / 64) * 64);

export function buildImageRequest({ model = DEFAULT_MODEL, prompt, negative = '', width, height, seed, steps = 28, scale = 5, sampler = 'k_euler_ancestral', samples = 1, image, strength = 0.7, noise = 0 }) {
  const v4 = /nai-diffusion-4/.test(model);
  const parameters = {
    width: round64(width), height: round64(height), scale, sampler, steps, n_samples: samples,
    seed: Number.isInteger(seed) ? seed : Math.floor(Math.random() * 2 ** 32),
    negative_prompt: negative, ucPreset: 0, qualityToggle: true, noise_schedule: 'karras',
  };
  if (v4) {
    parameters.params_version = 3;
    parameters.v4_prompt = { caption: { base_caption: prompt, char_captions: [] }, use_coords: false, use_order: true };
    parameters.v4_negative_prompt = { caption: { base_caption: negative, char_captions: [] }, legacy_uc: false };
  }
  if (image) Object.assign(parameters, { image, strength, noise, extra_noise_seed: parameters.seed });
  return { input: prompt, model, action: image ? 'img2img' : 'generate', parameters };
}

// Entries of a ZIP (stored or deflated), read from the central directory.
export function unzipFiles(buf) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('NovelAI 응답이 ZIP이 아닙니다');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + csize);
    out.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw) });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

export async function generateImages({ endpoint = DEFAULT_ENDPOINT, token, ...req }) {
  if (!token) throw new Error('NovelAI API 토큰이 설정되지 않았습니다. 설정 화면에서 Persistent API token을 넣어 주세요.');
  const res = await fetch(`${endpoint}/ai/generate-image`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/zip' },
    body: JSON.stringify(buildImageRequest(req)),
  });
  const body = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    let msg = body.toString('utf8');
    try { msg = JSON.parse(msg).message || msg; } catch { /* plain text */ }
    throw Object.assign(new Error(`NovelAI 오류 (${res.status}): ${msg}`), { status: res.status === 401 ? 401 : 502 });
  }
  return unzipFiles(body).filter((f) => f.name.toLowerCase().endsWith('.png')).map((f) => f.data);
}
