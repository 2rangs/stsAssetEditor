import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { makeClaude, suggestJoints, writeAnimation, DEFAULT_CLAUDE_MODEL } from '../server/claude.js';

const servers = [];
after(() => servers.forEach((s) => s.close()));

async function fakeClaude(reply) {
  const seen = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks));
    seen.push({ url: req.url, headers: req.headers, body });
    const r = typeof reply === 'function' ? reply(body) : reply;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(r) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); servers.push(srv);
  return { client: makeClaude({ apiKey: 'sk-test', baseURL: `http://127.0.0.1:${srv.address().port}` }), seen };
}

test('suggestJoints sends the picture and returns pixel joints', async () => {
  const { JOINTS } = await import('../server/puppet-rig.js');
  const joints = Object.fromEntries(JOINTS.map((k, i) => [k, i < 3 ? { x: 10 + i, y: 20 + i } : null]));
  const { client, seen } = await fakeClaude({ facing: 'right', joints, notes: 'ok' });
  const r = await suggestJoints(client, { imageB64: 'iVBORw0KGgo=', width: 200, height: 400 });
  assert.deepEqual(r.joints.neck, [11, 21]);
  assert.equal(r.joints.weapon_tip, undefined);
  assert.equal(r.facing, 'right');
  const req = seen[0];
  assert.equal(req.body.model, DEFAULT_CLAUDE_MODEL);
  assert.equal(DEFAULT_CLAUDE_MODEL, 'claude-opus-5-5');
  assert.equal(req.body.fallbacks, 'default');
  assert.match(req.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(req.body.output_config.format.type, 'json_schema');
  assert.ok(req.body.messages[0].content.some((b) => b.type === 'image'));
});

test('writeAnimation returns keys for known bones with the timing context in the prompt', async () => {
  const { client, seen } = await fakeClaude({ summary: 'slam', keys: [
    { bone: 'upper_arm_r', time: 0.2, rotate: 100, x: null, y: null, scaleX: null, scaleY: null },
    { bone: 'ghost', time: 0.2, rotate: 5, x: null, y: null, scaleX: null, scaleY: null },
  ] });
  const r = await writeAnimation(client, {
    bones: [{ name: 'root', parent: null, x: 0, y: 0, rotation: 0, length: 0 }, { name: 'upper_arm_r', parent: 'root', x: 10, y: 100, rotation: -60, length: 50 }],
    animation: { name: 'attack', duration: 1.17, events: [{ name: 'attack_slash_start', time: 0.4 }] },
    description: '칼을 머리 위로 들었다가 내려찍기',
  });
  assert.deepEqual(r.keys, [{ bone: 'upper_arm_r', time: 0.2, rotate: 100 }]);
  assert.equal(r.summary, 'slam');
  const text = JSON.stringify(seen[0].body.messages);
  assert.match(text, /1\.17/); assert.match(text, /attack_slash_start/); assert.match(text, /내려찍기/); assert.match(text, /upper_arm_r/);
});

test('a refusal becomes a readable error', async () => {
  const srv = http.createServer(async (req, res) => {
    for await (const _ of req);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: 'refusal', stop_sequence: null, stop_details: { type: 'refusal', category: null, explanation: 'no' }, usage: { input_tokens: 1, output_tokens: 0 } }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); servers.push(srv);
  const client = makeClaude({ apiKey: 'k', baseURL: `http://127.0.0.1:${srv.address().port}` });
  await assert.rejects(writeAnimation(client, { bones: [], animation: { name: 'a', duration: 1, events: [] }, description: 'x' }), /거절/);
});
