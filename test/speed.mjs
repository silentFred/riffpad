// Speed and black-box behaviour, on an isolated board (never the live one):
// - show/update calls wait for the tablet and say it rendered (render receipts)
// - big GLBs are compressed before upload and still render
// - with no tablet connected, the result says so instead of hanging
// - an unread queued Send turns into "Not picked up yet" after 2 minutes
// - the Send prompt tells the agent RiffPad is a black box
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { deliveryReceipt } from '../web/delivery.js';
import { feedbackPrompt } from '../src/agent-delivery.js';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-speed-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1' };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

// A noisy grid as an indexed GLB, large enough (> 4 MB) to be compressed.
function bigGlb(n = 640) {
  const pos = new Float32Array(n * n * 3);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = (y * n + x) * 3; pos[i] = x / 10; pos[i + 1] = y / 10; pos[i + 2] = Math.sin(x * 0.3) * Math.cos(y * 0.2);
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6); let k = 0;
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) {
    const a = y * n + x; idx.set([a, a + 1, a + n, a + 1, a + n + 1, a + n], k); k += 6;
  }
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
  const j = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'ground', mesh: 0, extras: { riffpadNodeId: 'ground' } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962 }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength, target: 34963 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n * n, type: 'VEC3', min: [0, 0, -1], max: [(n - 1) / 10, (n - 1) / 10, 1] },
      { bufferView: 1, componentType: 5125, count: idx.length, type: 'SCALAR' }],
  };
  let json = Buffer.from(JSON.stringify(j)); json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)]);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, json, bh, bin]);
}
function smallPatch() {
  const bin = Buffer.from(new Float32Array([0, 0, 2, 1, 0, 2, 0, 1, 2]).buffer);
  const j = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, extras: { riffpadNodeId: 'marker' } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteLength: bin.length }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 2], max: [1, 1, 2] }] };
  let json = Buffer.from(JSON.stringify(j)); json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)]);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(28 + json.length + bin.length, 8);
  jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, json, bh, bin]);
}

let hub, browser, client;
try {
  // Pure checks first.
  const now = Date.parse('2026-11-17T10:00:00Z');
  const fresh = deliveryReceipt({ id: 'f1', delivery: { status: 'queued', queuedAt: '2026-11-17T09:59:30Z' } }, now);
  const stale = deliveryReceipt({ id: 'f2', delivery: { status: 'queued', queuedAt: '2026-11-17T09:55:00Z' } }, now);
  assert.equal(fresh.status, 'queued');
  assert.equal(stale.status, 'stalled'); assert.equal(stale.label, 'Not picked up yet'); assert.match(stale.detail, /5 min/);
  const prompt = feedbackPrompt({ id: 'abc', note: 'make it red' }, { id: 'i1', title: 'Bull' });
  assert.match(prompt, /black box/); assert.match(prompt, /one-line plan/); assert.match(prompt, /before unrelated work/);

  hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/status')).status === 401) break; } catch {} await delay(50); }
  const token = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).token;
  client = new Client({ name: 'speed-test', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'bin/riffpad.js')], env }));
  const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 180000 }); return { text: r.content.map((c) => c.text || '').join('\n'), isError: !!r.isError }; };

  // No tablet: the result says so at once.
  const png = path.join(home, 'dot.png');
  fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  let t0 = Date.now();
  const offline = await call('riffpad_show_image', { path: png, title: 'Offline' });
  assert.match(offline.text, /No iPad is connected/); assert(Date.now() - t0 < 5000, 'offline show must not wait');

  // Empty the board first: with nothing open, a new item's 'items' and 'focus' messages both open it.
  const offlineId = /Item (\w+)/.exec(offline.text)[1];
  await fetch(`${base}/api/items/${offlineId}`, { method: 'DELETE', headers: { 'x-riffpad-token': token } });
  // Tablet connected: big GLB is compressed and the call reports it rendered.
  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } }); const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/?t=${encodeURIComponent(token)}`);
  await page.waitForFunction(() => document.querySelector('#conn')?.classList.contains('on'));
  const glbPath = path.join(home, 'ground.glb'); const raw = bigGlb(); fs.writeFileSync(glbPath, raw);
  t0 = Date.now();
  const shown = await call('riffpad_show_model', { path: glbPath, title: 'Ground', up_axis: 'z' });
  assert.match(shown.text, /Rendered on the iPad in [\d.]+ s/, shown.text); assert(!shown.isError);
  const id = /3D item (\w+)/.exec(shown.text)[1];
  const stored = JSON.parse(fs.readFileSync(path.join(home, 'state.json'))).items.find((i) => i.id === id);
  const storedBytes = fs.statSync(path.join(home, 'files', path.basename(stored.src))).size;
  assert(storedBytes < raw.length * 0.7, `compressed upload expected (${raw.length} -> ${storedBytes})`);
  await page.waitForFunction(() => riffpad?.stage?.meshes?.length === 1);
  // The first 3D item arrives as 'items' + 'focus' while the 3D viewer is still loading:
  // exactly one stage may exist (two would each record every Pencil stroke).
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.querySelectorAll('#stage canvas').length), 2, 'one 3D stage (renderer + overlay)');
  await page.mouse.move(400, 300); await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(400 + i * 12, 300 + i * 6);
  await page.mouse.up(); await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => riffpad.stage.draft.strokes.length), 1, 'one stroke must save once');
  await page.evaluate(() => { riffpad.stage.draft.strokes.length = 0; riffpad.stage.redraw(); });

  // A patch on the open item reports its render too.
  const patchPath = path.join(home, 'patch.glb'); fs.writeFileSync(patchPath, smallPatch());
  const updated = await call('riffpad_update_model', { item_id: id, expected_revision: 0, path: patchPath });
  assert.match(updated.text, /revision 1/); assert.match(updated.text, /Rendered on the iPad/, updated.text);
  assert.equal(await page.evaluate(() => riffpad.stage.modelRevision), 1);
  assert.deepEqual(errors, []);
  console.log(`PASS speed: offline result, render receipts (show ${(Date.now() - t0) / 1000}s incl. patch), one stroke per stroke, compression ${(raw.length / 1e6).toFixed(1)} -> ${(storedBytes / 1e6).toFixed(1)} MB, stalled-pickup receipt, black-box Send prompt`);
} finally {
  await client?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (hub?.exitCode === null) { const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done; }
  fs.rmSync(home, { recursive: true, force: true });
}
