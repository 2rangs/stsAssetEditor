// Compare an original skeleton summary with a replacement. Pure function (runs in browser and node tests).
// summary: { animations, events, bones, slots: string[], width, height }
// sceneRefs: { bones, slots } names the game's scenes attach effects to.

const missing = (need, have) => need.filter((n) => !have.includes(n));
const LIST_MAX = 20;
export const shortList = (names) => names.length > LIST_MAX ? `${names.slice(0, LIST_MAX).join(', ')} 외 ${names.length - LIST_MAX}개` : names.join(', ');

// Suggest which of the user's animations should play for each game animation name.
// Patterns are tried in order against names lowercased with separators removed ("Attack_01" → "attack01").
const IDLE = [/^idle$/, /idle/, /stand|breath|wait/];
const PATTERNS = {
  idle_loop: [/^idleloop$/, ...IDLE],
  attack: [/^attack$/, /^attack0?1$/, /attack/, /atk/, /slash|strike|shoot|swing/],
  attack_heavy: [/^attackheavy$/, /heavy|strong|smash|power|charge/, /^attack0?2$/, /attack/, /atk/],
  cast: [/^cast$/, /cast|skill|spell|magic|buff|special/],
  hurt: [/^hurt$/, /hurt|hit|damage|pain|flinch/],
  die: [/^die$/, /death|dead|die|dying|defeat|knockout/, /fall/],
  low_health_loop: [/^lowhealthloop$/, /lowhealth|tired|weak|injur/, ...IDLE],
  relaxed_loop: [/^relaxedloop$/, /relax|rest|calm/, ...IDLE],
};
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function suggestMapping(gameNames, myNames) {
  const out = {};
  for (const g of gameNames) {
    const exact = myNames.find((m) => norm(m) === norm(g));
    let pick = exact ?? null;
    for (const re of exact ? [] : PATTERNS[g] ?? [new RegExp(norm(g))]) {
      // Several matches ("fall", "crouch-from fall"): the shortest name is the closest one.
      pick = myNames.filter((m) => re.test(norm(m))).sort((a, b) => norm(a).length - norm(b).length)[0] ?? null;
      if (pick) break;
    }
    out[g] = pick;
  }
  return out;
}

export function summarize(skeletonData, bounds) {
  return {
    animations: skeletonData.animations.map((a) => a.name),
    events: skeletonData.events.map((e) => e.name),
    bones: skeletonData.bones.map((b) => b.name),
    slots: skeletonData.slots.map((s) => s.name),
    width: bounds.width,
    height: bounds.height,
  };
}

export function compare(orig, repl, sceneRefs = { bones: [], slots: [] }) {
  const errors = [], warnings = [], info = [], passes = [];

  const anim = missing(orig.animations, repl.animations);
  if (anim.length) warnings.push({ title: `원본 애니메이션 ${anim.length}개가 없습니다`, detail: anim.join(', ') });
  else passes.push({ title: `원본 애니메이션 ${orig.animations.length}개가 모두 있습니다` });

  const sceneBones = missing(sceneRefs.bones, repl.bones);
  const sceneSlots = missing(sceneRefs.slots, repl.slots);
  if (sceneBones.length || sceneSlots.length) {
    warnings.push({
      title: '게임 이펙트가 붙는 본/슬롯이 없습니다',
      detail: [sceneBones.length && `본: ${sceneBones.join(', ')}`, sceneSlots.length && `슬롯: ${sceneSlots.join(', ')}`].filter(Boolean).join(' / '),
    });
  } else if (sceneRefs.bones.length + sceneRefs.slots.length) {
    passes.push({ title: '게임 이펙트가 붙는 본/슬롯이 모두 있습니다' });
  }

  const ev = missing(orig.events, repl.events);
  if (ev.length) warnings.push({ title: `원본 이벤트 ${ev.length}개가 없습니다 (타격 타이밍·효과음)`, detail: ev.join(', ') });
  else if (orig.events.length) passes.push({ title: `원본 이벤트 ${orig.events.length}개가 모두 있습니다` });

  const ratio = Math.max(repl.height / orig.height || 0, repl.width / orig.width || 0);
  const shrink = Math.min(repl.height / orig.height || 0, repl.width / orig.width || 0);
  if (ratio > 2) warnings.push({ title: '교체본이 원본보다 훨씬 큽니다', detail: `기본 자세 크기가 원본의 ${ratio.toFixed(1)}배입니다. Spine 내보내기 배율을 확인하세요.` });
  else if (shrink > 0 && shrink < 0.5) warnings.push({ title: '교체본이 원본보다 훨씬 작습니다', detail: `기본 자세 크기가 원본의 ${shrink.toFixed(1)}배입니다.` });
  else passes.push({ title: '크기가 원본과 비슷합니다' });

  const otherBones = missing(orig.bones, repl.bones).filter((b) => !sceneRefs.bones.includes(b));
  if (otherBones.length) info.push({ title: `원본 본 중 ${otherBones.length}개가 없습니다 (게임 코드가 찾는 경우에만 문제)`, detail: shortList(otherBones) });

  return { errors, warnings, info, passes };
}
