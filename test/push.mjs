// Push delivery on an isolated board with a fake Codex (never the live board or real Codex):
// - Codex: after a Send is queued, an IDLE thread is woken through `codex app-server`;
//   a BUSY thread is left to drain its own queue; an unknown thread is not touched.
// - Claude Code: the bridge pushes a channel event for a Send on an item the session showed,
//   only to Claude clients, without consuming the Send, and not when a wait already took it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { threadState } from '../src/codex-wake.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-push-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const base = `http://127.0.0.1:${port}`;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const IDLE = '11111111-1111-4111-8111-111111111111', BUSY = '22222222-2222-4222-8222-222222222222', GONE = '33333333-3333-4333-8333-333333333333';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// Fake Codex home: one idle thread (last turn complete), one busy (turn started, fresh file).
const codexHome = path.join(home, 'codex'), day = path.join(codexHome, 'sessions/2026/11/18');
fs.mkdirSync(day, { recursive: true });
fs.writeFileSync(path.join(day, `rollout-a-${IDLE}.jsonl`), '{"type":"event_msg","payload":{"type":"task_started"}}\n{"type":"event_msg","payload":{"type":"task_complete"}}\n');
fs.writeFileSync(path.join(day, `rollout-b-${BUSY}.jsonl`), '{"type":"event_msg","payload":{"type":"task_complete"}}\n{"type":"event_msg","payload":{"type":"task_started"}}\n');
const env0 = { CODEX_HOME: codexHome };
assert.equal(threadState(IDLE, env0), 'idle'); assert.equal(threadState(BUSY, env0), 'busy'); assert.equal(threadState(GONE, env0), 'unknown');
assert.equal(threadState(BUSY, env0, Date.now() + 16 * 60 * 1000), 'idle', 'an unfinished turn older than 15 min counts as abandoned');

// Fake codex binary: `queue` confirms; `app-server` speaks just enough JSON-RPC and logs what it was asked.
const fake = path.join(home, 'codex-fake.mjs'), log = path.join(home, 'codex.log');
fs.writeFileSync(fake, `#!/usr/bin/env node
import fs from 'node:fs'; import readline from 'node:readline';
const a = process.argv.slice(2), log = ${JSON.stringify(log)};
if (a[0] === 'queue') { const t = a[a.indexOf('--thread') + 1]; fs.appendFileSync(log, 'queue ' + t + '\\n'); console.log('Queued message aaaaaaaa-0000-4000-8000-000000000000 for thread ' + t + '.'); }
else if (a[0] === 'app-server') {
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  readline.createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);
    if (m.method === 'initialize') out({ id: m.id, result: {} });
    if (m.method === 'thread/resume') { const threadId = m.params.threadId; fs.appendFileSync(log, 'resume ' + threadId + '\\n'); out({ id: m.id, result: { thread: {} } });
      setTimeout(() => out({ method: 'turn/started', params: { threadId, turn: { id: 'turn-1' } } }), 50);
      setTimeout(() => out({ id: 900, method: 'item/commandExecution/requestApproval', params: { threadId } }), 80);
      setTimeout(() => out({ method: 'thread/status/changed', params: { threadId, status: { type: 'idle' } } }), 150);
      setTimeout(() => out({ method: 'turn/completed', params: { threadId, turn: { id: 'turn-1' } } }), 200); }
    if (m.id === 900) fs.appendFileSync(log, 'approval ' + JSON.stringify(m.result) + '\\n'); });
  process.stdin.on('end', () => process.exit(0));
}`);
fs.chmodSync(fake, 0o755);

const env = { ...process.env, RIFFPAD_HOME: path.join(home, 'board'), RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1', RIFFPAD_CODEX_BIN: fake, CODEX_HOME: codexHome };
const hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], { cwd: root, env, stdio: 'ignore' });
const clients = [];
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/status')).status === 401) break; } catch {} await delay(50); }
  const token = JSON.parse(fs.readFileSync(path.join(home, 'board/config.json'))).token;
  const api = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', 'x-riffpad-token': token }, body: b && JSON.stringify(b) })).json();
  const newItem = async (title) => (await api('POST', '/api/items', { kind: 'image', format: 'png', data: PNG, title, focus: false })).item.id;
  const sendFb = (itemId, note) => api('POST', '/api/feedback', { itemId, note });
  const deliveryOf = async (itemId) => (await api('GET', `/api/items/${itemId}/agent`)).feedback.at(-1).delivery;
  const until = async (fn, ms = 5000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return v; await delay(60); } };

  // ---- Codex: idle thread is woken, approvals are declined ----
  const a = await newItem('Idle chat'); await api('PUT', `/api/items/${a}/agent`, { threadId: IDLE });
  await sendFb(a, 'wake up');
  const dA = await until(async () => { const d = await deliveryOf(a); return d?.wake === 'started' && d.wakeNote ? d : null; });
  assert.equal(dA?.status, 'queued'); assert.equal(dA.wake, 'started'); assert.match(dA.wakeNote, /approval/);
  await delay(2200);
  const logA = fs.readFileSync(log, 'utf8');
  assert.match(logA, new RegExp(`queue ${IDLE}\\n`)); assert.match(logA, new RegExp(`resume ${IDLE}\\n`));
  assert.match(logA, /approval \{"decision":"decline"\}/, 'approval requests are declined, never approved');

  // ---- Codex: busy and unknown threads are not resumed ----
  const b = await newItem('Busy chat'); await api('PUT', `/api/items/${b}/agent`, { threadId: BUSY }); await sendFb(b, 'later');
  assert.equal((await until(async () => { const d = await deliveryOf(b); return d?.wake ? d : null; })).wake, 'busy');
  const c = await newItem('Unknown chat'); await api('PUT', `/api/items/${c}/agent`, { threadId: GONE }); await sendFb(c, 'x');
  assert.equal((await until(async () => { const d = await deliveryOf(c); return d?.wake ? d : null; })).wake, 'unknown');
  const logB = fs.readFileSync(log, 'utf8');
  assert(!logB.includes(`resume ${BUSY}`) && !logB.includes(`resume ${GONE}`), 'only idle threads are resumed');

  // ---- Claude Code channel push ----
  const connect = async (name) => {
    const events = [], cl = new Client({ name, version: '1' });
    cl.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel') events.push(n.params); };
    await cl.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'bin/riffpad.js')], env }));
    clients.push(cl);
    const call = async (tool, args) => (await cl.callTool({ name: tool, arguments: args }, undefined, { timeout: 60000 })).content.map((x) => x.text || '').join('\n');
    return { cl, events, call };
  };
  const png = path.join(home, 'dot.png'); fs.writeFileSync(png, Buffer.from(PNG, 'base64'));
  const claude = await connect('claude-code'), codex = await connect('codex-mcp-client');
  assert.deepEqual(claude.cl.getServerCapabilities().experimental, { 'claude/channel': {} });
  const shown = /Item (\w+)/.exec(await claude.call('riffpad_show_image', { path: png, title: 'Mine' }))[1];
  const other = /Item (\w+)/.exec(await codex.call('riffpad_show_image', { path: png, title: 'Theirs' }))[1];
  await delay(2300);                                   // both push loops are watching now
  const fb = (await sendFb(shown, 'make it red')).feedback.id;
  await sendFb(other, 'for the other session');
  const ev = await until(() => claude.events[0], 6000);
  assert(ev, 'the Claude session gets a channel event');
  assert.equal(ev.meta.feedback_id, fb); assert.equal(ev.meta.item_id, shown); assert.match(ev.content, /riffpad_read_feedback/); assert.match(ev.content, /make it red/);
  await delay(1800);
  assert.equal(claude.events.length, 1, 'only its own items, once');
  assert.equal(codex.events.length, 0, 'non-Claude clients get no channel events');
  assert.match(await claude.call('riffpad_read_feedback', { feedback_id: fb }), /make it red/, 'the push did not consume the Send');

  // A Send taken by a blocking wait in the same session is not pushed as well.
  const waiting = claude.call('riffpad_wait_for_feedback', { item_id: shown, timeout_seconds: 20 });
  await delay(600); await sendFb(shown, 'taken by wait');
  assert.match(await waiting, /taken by wait/);
  await delay(2500);
  assert.equal(claude.events.length, 1, 'no duplicate event for a Send the wait already read');

  // Codex-connected items go to Codex, not to the channel.
  await claude.call('riffpad_follow', { item_id: a });
  await sendFb(a, 'codex owns this'); await delay(2500);
  assert.equal(claude.events.length, 1);
  console.log('PASS push: idle Codex thread woken (approvals declined), busy/unknown left alone, Claude channel event for own items only, non-consuming, no duplicates');
} finally {
  for (const cl of clients) await cl.close().catch(() => {});
  if (hub.exitCode === null) { const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done; }
  fs.rmSync(home, { recursive: true, force: true });
}
