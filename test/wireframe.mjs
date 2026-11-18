// Wireframe toggle for 3D items, on an isolated board (never the live one).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-wire-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const base = `http://127.0.0.1:${port}`;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function glb(id, z) {
  const bin = Buffer.from(new Float32Array([-1, -1, z, 1, -1, z, 0, 1, z]).buffer);
  const j = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, extras: { riffpadNodeId: id } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }], materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.8, 0.3, 0.2, 1] } }],
    buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, z], max: [1, 1, z] }] };
  let json = Buffer.from(JSON.stringify(j)); json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)]);
  const h = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + json.length + bin.length, 8);
  jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([h, jh, json, bh, bin]).toString('base64');
}
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], { cwd: root, env: { ...process.env, RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1' }, stdio: 'ignore' });
let browser;
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/status')).status === 401) break; } catch {} await delay(50); }
  const token = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).token;
  const api = async (m, p, b) => (await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', 'x-riffpad-token': token }, body: b && JSON.stringify(b) })).json();

  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'] });
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } }); const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}/?t=${encodeURIComponent(token)}`);
  await page.waitForFunction(() => document.querySelector('#conn')?.classList.contains('on'));

  // 2D item: no toggle.
  await api('POST', '/api/items', { kind: 'image', format: 'png', data: PNG, title: 'Flat' });
  await page.waitForFunction(() => riffpad?.stage?.constructor?.name === 'Stage2D');
  assert.equal(await page.locator('#wire-toggle').isHidden(), true, 'hidden for 2D items');

  // 3D item: toggle visible, starts shaded.
  const { item } = await api('POST', '/api/items', { kind: 'model', format: 'glb', data: glb('a', 0), title: 'Solid', upAxis: 'z' });
  await page.waitForFunction(() => riffpad?.stage?.meshes?.length === 1);
  const wires = () => page.evaluate(() => riffpad.stage.meshes.flatMap((m) => [].concat(m.material).map((x) => x.wireframe)));
  assert.equal(await page.locator('#wire-toggle').isVisible(), true, 'visible for 3D items');
  assert.deepEqual(await wires(), [false]);

  // Toggle on: model materials only, Pencil marks stay solid.
  await page.mouse.move(500, 350); await page.mouse.down(); for (let i = 1; i < 8; i++) await page.mouse.move(500 + i * 14, 350 + i * 5); await page.mouse.up();
  await page.locator('#wire-toggle').click();
  assert.deepEqual(await wires(), [true]);
  assert.equal(await page.locator('#wire-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => { let w = false; riffpad.stage.annot.traverse((o) => { if (o.material?.wireframe) w = true; }); return w; }), false, 'strokes stay solid');
  if (process.env.RIFFPAD_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RIFFPAD_SCREENSHOTS, 'wire-on.png') });

  // A patch arrives in the current mode.
  await api('POST', `/api/items/${item.id}/model-patches`, { expectedRevision: 0, data: glb('b', 0.5) });
  await page.waitForFunction(() => riffpad.stage.meshes.length === 2);
  assert.deepEqual(await wires(), [true, true], 'patched parts follow the mode');

  // Remembered after a reload.
  await page.reload();
  await page.waitForFunction(() => riffpad?.stage?.meshes?.length === 2);
  assert.deepEqual(await wires(), [true, true], 'persists on this device');
  assert.equal(await page.locator('#wire-toggle').getAttribute('aria-pressed'), 'true');

  // Agents can switch it, and snapshots report it.
  const r = await api('POST', '/api/control', { action: 'ui', wireframe: false });
  assert.equal(r.ok, true); assert.equal(r.state.wireframe, false);
  assert.deepEqual(await wires(), [false, false]);
  // Field of view slider: 3D only, changes the lens without moving the camera, persists, agent control.
  assert.equal(await page.locator('#fov-chip').isVisible(), true);
  const cam = () => page.evaluate(() => ({ fov: riffpad.stage.camera.fov, p: riffpad.stage.camera.position.toArray() }));
  const c0 = await cam(); assert.equal(c0.fov, 40);
  await page.locator('#fov').fill('75');
  const c1 = await cam(); assert.equal(c1.fov, 75); assert.deepEqual(c1.p, c0.p, 'the camera does not move');
  assert.equal(await page.locator('#fov-out').textContent(), '75°');
  await page.reload(); await page.waitForFunction(() => riffpad?.stage?.meshes?.length === 2);
  assert.equal((await cam()).fov, 75, 'field of view persists on this device');
  const r2 = await api('POST', '/api/control', { action: 'ui', fov: 30 });
  assert.equal(r2.state.fov, 30); assert.equal((await cam()).fov, 30); assert.equal(await page.locator('#fov').inputValue(), '30');
  if (process.env.RIFFPAD_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.RIFFPAD_SCREENSHOTS, 'fov.png') });
  assert.deepEqual(errors, []);
  console.log('PASS field of view slider; wireframe: hidden for 2D, toggles model materials only, patches follow the mode, persists, agent control and snapshot state');
} finally {
  await browser?.close().catch(() => {});
  if (hub.exitCode === null) { const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done; }
  fs.rmSync(home, { recursive: true, force: true });
}
