// Board item management on an isolated hub. Never uses the user's live board.
// node test/items.mjs (optional RIFFPAD_TEST_PORT, default 7431; RIFFPAD_SCREENSHOTS=<dir> keeps captures)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-items-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Test must not use live ports');
const env = { ...process.env, RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1', RIFFPAD_AUTO_ARCHIVE_DAYS: '7' };
let hub, token, browser;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function start() {
  hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], { cwd: root, env, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) { if (hub.exitCode !== null) throw Error('Scratch hub failed to start'); try { const r = await fetch(`http://127.0.0.1:${port}/api/status`); if (r.status === 401) return; } catch {} await delay(50); }
  throw Error('Hub startup timed out');
}
async function stop() { if (!hub || hub.exitCode !== null) return; const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done; }
const api = async (method, route, data) => { const r = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'content-type': 'application/json', 'x-riffpad-token': token }, ...(data ? { body: JSON.stringify(data) } : {}) }); return { status: r.status, body: await r.json() }; };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const add = async (title) => (await api('POST', '/api/items', { kind: 'image', title, format: 'png', data: PNG, focus: false })).body.item;
const items = async () => (await api('GET', '/api/items')).body.items;
try {
  await start(); token = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).token;
  const [a, b, c, d] = [await add('Alpha'), await add('Bravo'), await add('Charlie'), await add('Delta')];

  // validation
  assert.equal((await api('POST', '/api/items/manage', { action: 'zap', ids: [a.id] })).status, 400);
  assert.equal((await api('POST', '/api/items/manage', { action: 'archive' })).status, 400);
  assert.equal((await api('POST', '/api/items/manage', { action: 'archive', ids: ['missing'] })).status, 404);
  assert.equal((await api('POST', '/api/items/manage', { action: 'pin', olderThanDays: 1 })).status, 400);

  // pin, archive, restore by id
  assert.deepEqual((await api('POST', '/api/items/manage', { action: 'pin', ids: [a.id] })).body.ids, [a.id]);
  assert.deepEqual((await api('POST', '/api/items/manage', { action: 'archive', ids: [b.id, c.id] })).body.ids.sort(), [b.id, c.id].sort());
  let all = await items();
  assert(all.find((i) => i.id === a.id).pinned && all.find((i) => i.id === b.id).archivedAt && !all.find((i) => i.id === d.id).archivedAt);
  assert.deepEqual((await api('POST', '/api/items/manage', { action: 'restore', ids: [c.id] })).body.ids, [c.id]);

  // tidy by age: make everything old, give Delta unread feedback; only unpinned, idle, active items archive
  const st = JSON.parse(fs.readFileSync(path.join(home, 'state.json')));
  await stop();
  for (const it of st.items) { it.createdAt = new Date(Date.now() - 30 * 86400000).toISOString(); delete it.restoredAt; }
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify(st));
  await start();
  await api('POST', '/api/feedback', { itemId: d.id, note: 'unread', image: 'data:image/png;base64,' + PNG });
  const aged = (await api('POST', '/api/items/manage', { action: 'archive', olderThanDays: 7 })).body.ids;
  assert.deepEqual(aged, [c.id], 'age-based archive skips pinned (Alpha), already archived (Bravo) and unread (Delta)');

  // delete removes item, feedback, activity and files
  await api('POST', '/api/activity', { message: 'on Bravo', itemId: b.id });
  const bravoFile = path.join(home, 'files', path.basename(b.src));
  assert(fs.existsSync(bravoFile));
  assert.deepEqual((await api('POST', '/api/items/manage', { action: 'delete', olderThanDays: 7 })).body.ids.sort(), [b.id, c.id].sort(), 'delete by age takes archived items only');
  assert(!fs.existsSync(bravoFile), 'deleted item files are removed');
  assert(!(await api('GET', '/api/activity')).body.entries.some((e) => e.itemId === b.id));
  assert.equal((await api('DELETE', `/api/items/${b.id}`)).status, 404);

  // MCP tools
  const call = async (tool, args) => JSON.parse((await exec(process.execPath, ['test/call.mjs', tool, JSON.stringify(args)], { cwd: root, env })).stdout.match(/\{[\s\S]*\}|\[[\s\S]*\]/)[0]);
  await api('POST', '/api/items/manage', { action: 'archive', ids: [d.id] });
  const listed = await call('riffpad_list_items', {});
  assert.deepEqual(listed.map((i) => i.id), [a.id], 'archived items are hidden from the list');
  assert.equal((await call('riffpad_list_items', { include_archived: true })).length, 2);
  assert.deepEqual((await call('riffpad_manage_items', { action: 'restore', item_ids: [d.id] })).ids, [d.id]);

  // auto-archive runs on hub start
  const e = await add('Echo');
  await stop();
  const st2 = JSON.parse(fs.readFileSync(path.join(home, 'state.json')));
  st2.items.find((i) => i.id === e.id).createdAt = new Date(Date.now() - 10 * 86400000).toISOString();
  st2.feedback = [];
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify(st2));
  await start(); await delay(5600);
  assert((await items()).find((i) => i.id === e.id).archivedAt, 'auto-archive');

  // iPad sidebar: view switch, ⋯ menu, Select mode
  let chromium;
  try { ({ chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')); } catch { console.log('SKIP UI: Playwright not installed'); }
  if (chromium) {
    browser = await chromium.launch({ args: ['--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
    const errors = []; page.on('pageerror', (er) => errors.push(String(er)));
    await page.goto(`http://127.0.0.1:${port}/?t=${token}`);
    await page.waitForSelector('#items li');
    const titles = async () => page.$$eval('#items li .t', (els) => els.map((x) => x.textContent));
    assert.deepEqual(await titles(), ['Alpha', 'Delta'], 'pinned first, archived hidden');
    const shots = process.env.RIFFPAD_SCREENSHOTS;
    if (shots) await page.screenshot({ path: path.join(shots, 'items-active.png') });
    await page.click('#view-archived'); await page.waitForTimeout(150);
    assert.deepEqual(await titles(), ['Echo']);
    assert(await page.isVisible('#items li.purge'));
    if (shots) await page.screenshot({ path: path.join(shots, 'items-archived.png') });
    await page.click('#view-active');
    await page.click('#items li:nth-child(2) .glyph.more');
    assert(await page.isVisible('#item-menu'));
    await page.waitForTimeout(300);                         // let the menu's pop-in finish
    if (shots) await page.screenshot({ path: path.join(shots, 'items-menu.png') });
    await page.click('#item-menu .menu-row:has-text("Archive")'); await page.waitForTimeout(400);
    assert.deepEqual(await titles(), ['Alpha']);
    await page.click('#select-btn'); await page.click('#items li'); await page.waitForTimeout(100);
    assert.equal(await page.textContent('#bulk-count'), '1 selected');
    if (shots) await page.screenshot({ path: path.join(shots, 'items-select.png') });
    await page.click('#bulk-archive'); await page.waitForTimeout(400);
    assert.equal((await items()).filter((i) => !i.archivedAt).length, 0);
    assert(await page.isVisible('#items-empty'));
    assert.deepEqual(errors, []);
  }
  console.log('PASS items: pin/archive/restore/delete by id, age-based tidying with guards, file and activity cleanup, MCP tools, auto-archive, sidebar UI');
} finally { await browser?.close(); await stop(); fs.rmSync(home, { recursive: true, force: true }); }
