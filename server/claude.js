// Claude reads a character picture to place its joints, and turns a described action into Spine keyframes.
// Claude never draws: pixels come from the user (or NovelAI); Claude only returns coordinates and numbers.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { JOINTS } from './puppet-rig.js';

export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';

// With no key, the SDK resolves ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN / an `ant auth login` profile.
export function makeClaude({ apiKey, baseURL } = {}) {
  return new Anthropic({ ...(apiKey ? { apiKey } : {}), ...(baseURL ? { baseURL } : {}) });
}

// Structured output on the beta path so a policy decline is retried on a fallback model ("default" routing).
async function ask(client, { model = DEFAULT_CLAUDE_MODEL, system, content, schema, effort = 'medium' }) {
  const res = await client.beta.messages.parse({
    model,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort, format: betaZodOutputFormat(schema) },
    system,
    messages: [{ role: 'user', content }],
  });
  if (res.stop_reason === 'refusal') throw Object.assign(new Error(`Claude가 요청을 거절했습니다${res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : ''}`), { status: 422 });
  if (res.stop_reason === 'max_tokens') throw Object.assign(new Error('Claude 응답이 너무 길어 잘렸습니다. 설명을 더 짧게 해 보세요.'), { status: 422 });
  if (!res.parsed_output) throw Object.assign(new Error('Claude 응답을 해석하지 못했습니다'), { status: 502 });
  return res.parsed_output;
}

const Point = z.object({ x: z.number(), y: z.number() }).nullable();
const JointsSchema = z.object({
  facing: z.enum(['left', 'right']),
  joints: z.object(Object.fromEntries(JOINTS.map((j) => [j, Point]))),
  notes: z.string(),
});

export async function suggestJoints(client, { imageB64, width, height, model }) {
  const out = await ask(client, {
    model,
    system: 'You place rigging joints on 2D game character art. Answer with pixel coordinates in the given image (origin top-left, x right, y down).',
    content: [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: imageB64 } },
      { type: 'text', text: `The image is ${width}×${height} pixels and shows one full-body character for a side-view card battle game.
Give the pixel position of each joint. "_l" means the limb on the LEFT side of the image, "_r" the one on the right — not the character's own left/right.
head = centre of the head; neck = base of the neck; pelvis = centre of the hips; hand = centre of the hand (grip point if holding something); foot = the sole/ankle where it touches the ground; weapon_tip = far end of a held weapon.
Use null for a joint that is not visible and cannot be reasonably inferred. facing = the direction the character faces.` },
    ],
    schema: JointsSchema,
  });
  const joints = Object.fromEntries(Object.entries(out.joints).filter(([, p]) => p).map(([k, p]) => [k, [p.x, p.y]]));
  return { facing: out.facing, joints, notes: out.notes };
}

const Key = z.object({
  bone: z.string(), time: z.number(),
  rotate: z.number().nullable(), x: z.number().nullable(), y: z.number().nullable(),
  scaleX: z.number().nullable(), scaleY: z.number().nullable(),
});
const AnimationSchema = z.object({ summary: z.string(), keys: z.array(Key) });

/**
 * bones: [{ name, parent, x, y, rotation, length }] setup pose (x, y, rotation in WORLD space, y up);
 * animation: { name, duration, events: [{ name, time }] }; previous: earlier keys to refine with `feedback`.
 */
export async function writeAnimation(client, { bones, animation, description, previous = null, feedback = '', facing = 'right', imageB64 = null, model }) {
  const loop = /loop/.test(animation.name);
  const text = `Write Spine 4.2 keyframes for the game animation "${animation.name}" (${animation.duration.toFixed(2)} s${loop ? ', looping: the first and last pose must match' : ''}).
The character faces ${facing}. Requested action: ${description}
${animation.events.length ? `The game fires these events at fixed times — put the matching moment (e.g. the impact of a hit) there: ${animation.events.map((e) => `${e.name} at ${e.time.toFixed(2)} s`).join(', ')}.` : ''}
Skeleton in its setup pose (world space, y up, units = pixels, rotation in degrees counter-clockwise from +x):
${bones.map((b) => `- ${b.name} (parent ${b.parent ?? 'none'}): at (${b.x.toFixed(0)}, ${b.y.toFixed(0)}), rotation ${b.rotation.toFixed(0)}, length ${b.length.toFixed(0)}`).join('\n')}
Rules for each key: "rotate" = degrees ADDED to that bone's setup rotation (positive = counter-clockwise; children follow their parent); "x"/"y" = offset in pixels in the parent's space (use mostly on "hips"/"root" to move the whole body); "scaleX"/"scaleY" = multipliers (1 = unchanged). Use null for properties you don't key. Times in seconds from 0 to ${animation.duration.toFixed(2)}. Key only bones that move; start every moving bone at its rest value at time 0 unless the action starts mid-motion. Aim for readable game animation: anticipation, a fast strike, follow-through, recovery.
${previous ? `Previous version (refine it, keep what works):\n${JSON.stringify(previous)}\nChange request: ${feedback}` : ''}
Reply with a one-sentence Korean summary of the motion and the keys.`;
  const content = [...(imageB64 ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: imageB64 } }] : []), { type: 'text', text }];
  const out = await ask(client, {
    model,
    system: 'You are a 2D game animator who writes Spine skeletal animation as precise keyframes.',
    content, schema: AnimationSchema, effort: 'high',
  });
  const known = new Set(bones.map((b) => b.name));
  const keys = out.keys.filter((k) => known.has(k.bone)).map((k) => Object.fromEntries(Object.entries(k).filter(([, v]) => v !== null)));
  return { summary: out.summary, keys };
}
