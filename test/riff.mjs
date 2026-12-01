// Dedicated riff agents, on an isolated board with a fake Claude binary (no account, no live board):
// start validation, a Send goes straight to the agent with an instant acknowledgement, progress
// streams to the activity feed, new versions keep the agent, Sends queue while it works,
// Stop interrupts, stop removes it, and a hub restart resumes the same session.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-riff-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const base = `http://127.0.0.1:${port}`;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Fake `claude`: logs its arguments and config dir, then answers each user line with a short
// streamed turn. A message containing "slow" takes 3 s unless it is interrupted.
const fake = path.join(home, 'claude-fake.mjs'), log = path.join(home, 'claude.log');
fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from 'node:fs'; import readline from 'node:readline';
const log = ${JSON.stringify(log)}; const a = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify({ args: a, configDir: process.env.CLAUDE_CONFIG_DIR || null, cwd: process.cwd() }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 'x' });
let busy = null, queue = [];
const finish = (interrupted) => { busy = null; out({ type: 'result', subtype: interrupted ? 'error_during_execution' : 'success', is_error: !!interrupted, duration_ms: 42, result: '' }); if (queue.length) run(queue.shift()); };
function run(text) {
  const id = /Feedback ID: (\\w+)/.exec(text)?.[1];
  out({ type: 'stream_event', event: { type: 'message_start' } });
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'I will handle ' + id + '.' } } });
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__riffpad__riffpad_read_feedback', input: {} }] } });
  busy = setTimeout(() => { out({ type: 'stream_event', event: { type: 'message_start' } }); out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Done with ' + id + '.' } } }); finish(false); }, text.includes('slow') ? 3000 : 150);
}
readline.createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
  if (m.type === 'control_request' && m.request?.subtype === 'interrupt') { if (busy) { clearTimeout(busy); finish(true); } return; }
  const text = m.message.content[0].text; busy ? queue.push(text) : run(text); });
process.stdin.on('end', () => process.exit(0));`);
fs.chmodSync(fake, 0o755);
const proj = path.join(home, 'proj'); fs.mkdirSync(proj);
const cfgDir = path.join(home, 'claude-config');
const env = { ...process.env, RIFFPAD_HOME: path.join(home, 'board'), RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1', RIFFPAD_CLAUDE_BIN: fake, RIFFPAD_CLAUDE_CONFIG_DIR: cfgDir, RIFFPAD_CODEX_BIN: path.join(home, 'no-codex') };

let hub, token;
const startHub = async () => {
  hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/status')).status === 401) break; } catch {} await delay(50); }
  token = JSON.parse(fs.readFileSync(path.join(home, 'board/config.json'))).token;
};
const stopHub = async () => { if (hub?.exitCode === null) { const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done; } };
const api = async (m, p, b) => { const r = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', 'x-riffpad-token': token }, body: b && JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; };
const until = async (fn, ms = 6000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return v; await delay(50); } };
const itemOf = async (id) => (await api('GET', '/api/items')).items.find((i) => i.id === id);
const acts = async () => (await api('GET', '/api/activity')).entries.filter((e) => e.agent === 'Riff agent');
const brief = 'The item is poster.png, made by ./make.sh in this folder. Edit make.sh, run it, show the image again.';

try {
  await startHub();
  const id = (await api('POST', '/api/items', { kind: 'image', format: 'png', data: PNG, title: 'Poster', focus: false })).item.id;
  const route = `/api/items/${id}/riff`;

  // Validation: the brief and folder are required, and the modes are a closed list.
  for (const bad of [{ cwd: proj, brief: 'short' }, { cwd: 'relative', brief }, { cwd: path.join(home, 'missing'), brief }, { cwd: proj, brief, permissionMode: 'bypassPermissions' }, { cwd: proj, brief, effort: 'ultra' }, { cwd: proj, brief, model: 'x; rm -rf' }])
    assert.equal((await api('PUT', route, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  assert.equal((await api('GET', route)).riffAgent, null);

  const started = await api('PUT', route, { cwd: proj, brief, effort: 'low' });
  assert.equal(started.status, 200); assert.equal(started.riffAgent.model, 'sonnet'); assert.equal(started.riffAgent.permissionMode, 'auto');
  const first = JSON.parse((await until(() => fs.existsSync(log) && fs.readFileSync(log, 'utf8').trim().split('\n')[0])));
  assert.equal(first.configDir, cfgDir, 'uses the configured Claude account'); assert.equal(fs.realpathSync(first.cwd), fs.realpathSync(proj));
  assert(first.args.includes('--session-id') && !first.args.includes('--resume'), 'warm start with a fresh session');
  assert(first.args.includes('--strict-mcp-config'), 'only the RiffPad tools are loaded');
  const mcp = JSON.parse(first.args[first.args.indexOf('--mcp-config') + 1]).mcpServers.riffpad.env;
  assert.equal(mcp.RIFFPAD_PORT, String(port)); assert.equal(mcp.RIFFPAD_HOME, env.RIFFPAD_HOME); assert(mcp.RIFFPAD_RIFF_SESSION);
  assert.match(first.args[first.args.indexOf('--append-system-prompt') + 1], /make\.sh/);

  // A Send goes straight to the agent: instant acknowledgement, streamed text, done.
  const fb = (await api('POST', '/api/feedback', { itemId: id, note: 'make it green' })).feedback;
  assert.equal(fb.delivery.provider, 'riff'); assert.equal(fb.delivery.wake, 'started');
  const done = await until(async () => (await acts()).find((e) => e.status === 'done'));
  assert(done, 'the turn finishes'); assert.match(done.message, new RegExp(`I will handle ${fb.id}\\.`)); assert.match(done.message, new RegExp(`Done with ${fb.id}\\.`));
  assert.equal(done.itemId, id);
  const after = await itemOf(id); assert.equal(after.riffAgent.status, 'idle'); assert.equal(after.riffAgent.turns, 1); assert.equal(after.riffAgent.lastTurnMs, 42);
  assert.equal((await api('GET', `/api/feedback/watch?after=2000-01-01T00:00:00.000Z`)).feedback.find((f) => f.id === fb.id)?.codex, true, 'not pushed to other sessions as well');

  // A new version shown by the agent's own bridge keeps the agent; other new items do not.
  const v2 = (await api('POST', '/api/items', { kind: 'image', format: 'png', data: PNG, title: 'Poster, v2', focus: false, riffSession: mcp.RIFFPAD_RIFF_SESSION })).item.id;
  const other = (await api('POST', '/api/items', { kind: 'image', format: 'png', data: PNG, title: 'Other', focus: false })).item.id;
  assert((await itemOf(v2)).riffAgent, 'v2 inherits'); assert(!(await itemOf(other)).riffAgent);

  // Sends queue while it works; Stop interrupts the current turn and drops the queue.
  const slow = (await api('POST', '/api/feedback', { itemId: v2, note: 'slow one' })).feedback;
  const queued = (await api('POST', '/api/feedback', { itemId: v2, note: 'second' })).feedback;
  assert.equal(slow.delivery.wake, 'started'); assert.equal(queued.delivery.wake, 'busy');
  await until(async () => (await itemOf(v2)).riffAgent.status === 'working');
  assert.equal((await api('POST', `/api/items/${v2}/riff/interrupt`, {})).interrupted, true);
  const stopped = await until(async () => (await acts()).find((e) => e.status === 'waiting' && /Stopped\./.test(e.message)));
  assert(stopped, 'a stopped turn is reported as stopped, not as an error');
  await delay(500);
  assert(!(await acts()).some((e) => e.message.includes(`Done with ${queued.id}`)), 'the queued Send is dropped on Stop');
  assert.equal((await api('POST', `/api/items/${v2}/riff/interrupt`, {})).interrupted, false, 'nothing to stop when idle');

  // After a hub restart the next Send resumes the same session.
  await stopHub(); fs.writeFileSync(log, ''); await startHub();
  const again = (await api('POST', '/api/feedback', { itemId: v2, note: 'after restart' })).feedback;
  await until(async () => (await acts()).find((e) => e.message.includes(`Done with ${again.id}`)));
  const afterRestart = (await acts()).filter((e) => e.message.includes(`Done with ${again.id}`));
  assert.equal(afterRestart.length, 1); assert(!afterRestart[0].message.includes(fb.id), 'a reply after a restart is a new entry, not an overwrite of an old one');
  assert((await acts()).some((e) => e.message.includes(`Done with ${fb.id}`)), 'the earlier reply is still in the feed');
  const resumed = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n')[0]);
  assert.equal(resumed.args[resumed.args.indexOf('--resume') + 1], mcp.RIFFPAD_RIFF_SESSION, 'resumes the session');

  // A Codex-connected item cannot also get a riff agent; stop removes it from every version.
  await api('PUT', `/api/items/${other}/agent`, { threadId: '11111111-1111-4111-8111-111111111111' });
  assert.equal((await api('PUT', `/api/items/${other}/riff`, { cwd: proj, brief })).status, 400);
  assert.equal((await api('DELETE', `/api/items/${v2}/riff`)).riffAgent, null);
  assert(!(await itemOf(id)).riffAgent && !(await itemOf(v2)).riffAgent);
  const plain = (await api('POST', '/api/feedback', { itemId: v2, note: 'no agent now' })).feedback;
  assert.notEqual(plain.delivery?.provider, 'riff');
  console.log('PASS riff agent: validation, configured account, direct Send with instant ack and streamed progress, version inheritance, queue, Stop, restart resume, removal');
} finally {
  await stopHub();
  fs.rmSync(home, { recursive: true, force: true });
}
