// Turn one or more finished character images into a Spine 4.2 skeleton: a single "body" bone and slot,
// one atlas page per image, and a simple procedural motion for every animation the game asks for.
// Image bottoms sit on the ground line (y = 0), like the game's own characters.
import path from 'node:path';
import { loadRuntime } from './spine-runtimes.js';
import { Writer42 } from './spine-convert.js';

const DEFAULT_GAME = ['idle_loop', 'attack', 'attack_heavy', 'cast', 'hurt', 'die', 'low_health_loop', 'relaxed_loop']
  .map((name) => ({ name, duration: name === 'die' ? 2.3 : name.endsWith('loop') ? 2 : 1.2, events: [] }));

const base = (file) => path.posix.basename(file, path.posix.extname(file));

// Keyframes per motion kind, as fractions of the animation's duration. t: 0..1.
export function motionFor(name) {
  const n = name.toLowerCase();
  if (n.includes('die') || n.includes('death')) return {
    rotate: [[0, 0], [0.55, 78], [1, 82]], translate: [[0, 0, 0], [0.55, 20, -10], [1, 24, -12]], alpha: [[0, 1], [0.5, 1], [1, 0]],
  };
  if (n.includes('hurt') || n.includes('hit')) return {
    translate: [[0, 0, 0], [0.12, -28, 0], [1, 0, 0]], rotate: [[0, 0], [0.12, 6], [1, 0]], tint: [[0, 1, 1, 1], [0.1, 1, 0.45, 0.45], [0.5, 1, 1, 1], [1, 1, 1, 1]],
  };
  if (n.includes('heavy')) return {
    translate: [[0, 0, 0], [0.3, -40, 0], [0.48, 110, 6], [0.7, 90, 0], [1, 0, 0]], rotate: [[0, 0], [0.3, 10], [0.48, -14], [1, 0]],
  };
  if (n.includes('attack')) return {
    translate: [[0, 0, 0], [0.25, -20, 0], [0.42, 70, 4], [0.65, 55, 0], [1, 0, 0]], rotate: [[0, 0], [0.25, 6], [0.42, -9], [1, 0]],
  };
  if (n.includes('cast')) return {
    translate: [[0, 0, 0], [0.4, 0, 18], [0.7, 0, 18], [1, 0, 0]], scale: [[0, 1, 1], [0.45, 1.05, 1.05], [1, 1, 1]],
  };
  const slow = n.includes('low_health') ? 1.6 : 1; // tired breathing
  return { scale: [[0, 1, 1], [0.5, 1 + 0.012 * slow, 1 - 0.02 * slow], [1, 1, 1]], translate: [[0, 0, 0], [0.5, 0, -3 * slow], [1, 0, 0]] };
}

export function buildSpriteSkeleton({ images, assign = {}, game = null }) {
  if (!images?.length) throw new Error('캐릭터 그림이 하나 이상 필요합니다');
  const S = loadRuntime('4.2');
  const names = images.map((im) => im.name);
  const defaultImage = assign.idle_loop && names.includes(assign.idle_loop) ? assign.idle_loop : names[0];

  const data = new S.SkeletonData();
  data.referenceScale = 100;
  const root = new S.BoneData(0, 'root', null);
  const body = new S.BoneData(1, 'body', root);
  data.bones.push(root, body);
  const slot = new S.SlotData(0, 'body', body);
  slot.attachmentName = base(defaultImage);
  data.slots.push(slot);

  const skin = new S.Skin('default');
  for (const im of images) {
    const a = new S.RegionAttachment(base(im.name), base(im.name));
    a.x = 0; a.y = im.height / 2; a.width = im.width; a.height = im.height;
    skin.setAttachment(0, base(im.name), a);
  }
  data.skins.push(skin);
  data.defaultSkin = skin;
  const maxH = Math.max(...images.map((im) => im.height));
  data.width = Math.max(...images.map((im) => im.width)); data.height = maxH;

  for (const g of game?.animations?.length ? game.animations : DEFAULT_GAME) {
    const d = g.duration > 0 ? g.duration : 1;
    const m = motionFor(g.name);
    const tl = [];
    const image = assign[g.name] && names.includes(assign[g.name]) ? assign[g.name] : defaultImage;
    const at = new S.AttachmentTimeline(1, 0);
    at.setFrame(0, 0, base(image));
    tl.push(at);
    // Movement scales with the character so small and large images move alike (keys are in % of height).
    const k = maxH / 800;
    if (m.translate) { const t = new S.TranslateTimeline(m.translate.length, 0, 1); m.translate.forEach(([f, x, y], i) => t.setFrame(i, f * d, x * k, y * k)); tl.push(t); }
    if (m.rotate) { const t = new S.RotateTimeline(m.rotate.length, 0, 1); m.rotate.forEach(([f, v], i) => t.setFrame(i, f * d, v)); tl.push(t); }
    if (m.scale) { const t = new S.ScaleTimeline(m.scale.length, 0, 1); m.scale.forEach(([f, x, y], i) => t.setFrame(i, f * d, x, y)); tl.push(t); }
    if (m.alpha) { const t = new S.AlphaTimeline(m.alpha.length, 0, 0); m.alpha.forEach(([f, v], i) => t.setFrame(i, f * d, v)); tl.push(t); }
    if (m.tint) { const t = new S.RGBATimeline(m.tint.length, 0, 0); m.tint.forEach(([f, r, gg, b], i) => t.setFrame(i, f * d, r, gg, b, 1)); tl.push(t); }
    data.animations.push(new S.Animation(g.name, tl, d));
  }

  const atlasText = images.map((im) => `${im.name}\nsize:${im.width},${im.height}\nfilter:Linear,Linear\n${base(im.name)}\nbounds:0,0,${im.width},${im.height}\n`).join('\n');
  return { skel: new Writer42(S, data).write(), atlasText };
}
