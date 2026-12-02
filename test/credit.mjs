// The Desert Ant Labs credit, on a scratch board (never the live one): the sidebar button shows when
// Shapes or Voz is in use, opens a sheet that names both models with working links, and closes again.
// RIFFPAD_SCREENSHOTS=<dir> saves the sheet in light, dark and phone sizes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const base = `http://127.0.0.1:${port}`, delay = (ms) => new Promise((r) => setTimeout(r, ms));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-credit-'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RIFFPAD_')));
const hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], {
  cwd: root, stdio: 'ignore', env: { ...clean, RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1', RIFFPAD_NO_BONJOUR: '1' },
});
let browser;
try {
  for (let i = 0; i < 100; i++) { assert.equal(hub.exitCode, null, 'Scratch hub startup failed'); try { if ((await fetch(base + '/api/status')).status === 401) break; } catch {} await delay(50); }
  const token = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).token;
  const status = await (await fetch(base + '/api/status', { headers: { 'x-riffpad-token': token } })).json();
  await fetch(base + '/api/items', { method: 'POST', headers: { 'content-type': 'application/json', 'x-riffpad-token': token }, body: JSON.stringify({ kind: 'blank', title: 'Credit check' }) });

  browser = await chromium.launch({ headless: true });
  const p = await browser.newPage({ viewport: { width: 1366, height: 938 } }), errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(base + '/?t=' + encodeURIComponent(token)); await p.waitForFunction(() => window.riffpad?.stage);

  // The art is served, so the sheet is not an empty box.
  const art = await fetch(base + '/app/desertant-dunes.jpg', { headers: { 'x-riffpad-token': token } });
  assert.equal(art.status, 200); assert.equal(art.headers.get('content-type'), 'image/jpeg');

  const credit = p.locator('#credit'), sheet = p.locator('#da-sheet');
  if (!status.shapes && status.voice === 'off') {
    assert(await credit.isHidden(), 'no Desert Ant Labs model in use, so no credit');
    console.log('PASS credit: hidden when neither Shapes nor Voz is in use (nothing else to check on this computer)');
  } else {
    await p.waitForFunction(() => !document.querySelector('#credit').hidden);
    await p.evaluate(() => document.querySelector('#board').classList.add('open'));
    assert.match(await credit.textContent(), /Powered by Desert Ant Labs/);
    assert(await sheet.isHidden());
    await credit.click();
    assert(await sheet.isVisible());
    assert.equal(await p.evaluate(() => document.activeElement.id), 'da-close');
    assert.match(await p.locator('#da-title').textContent(), /Desert Ant Labs/);
    // Every link leaves the board in a new tab, to a Desert Ant Labs address.
    const links = await sheet.locator('a').evaluateAll((as) => as.map((a) => ({ href: a.href, target: a.target, rel: a.rel })));
    assert(links.length >= 6);
    for (const l of links) { assert.match(l.href, /^https:\/\/(([a-z]+\.)?desertant\.com|github\.com\/Desert-Ant-Labs)(\/|$)/, l.href); assert.equal(l.target, '_blank'); assert.match(l.rel, /noopener/); }
    for (const want of ['https://desertant.com/models/shapes/', 'https://desertant.com/models/voz/']) assert(links.some((l) => l.href === want), want);
    // Each model says where it runs.
    assert.notEqual(await p.locator('#da-shapes-state').textContent(), '');
    assert.notEqual(await p.locator('#da-voz-state').textContent(), '');
    // The lockup sits on the light part of the art, inside the card.
    const hero = await p.locator('.da-hero').boundingBox(), brand = await p.locator('.da-brand').boundingBox();
    assert(brand.x >= hero.x && brand.x + brand.width <= hero.x + hero.width + 1 && brand.y + brand.height <= hero.y + hero.height + 1, 'lockup spills out of the art');

    const out = process.env.RIFFPAD_SCREENSHOTS; if (out) fs.mkdirSync(out, { recursive: true });
    for (const [name, width, height, dark] of [['credit-ipad', 1366, 938, false], ['credit-dark', 1180, 820, true], ['credit-phone', 390, 844, false], ['credit-landscape', 844, 390, true]]) {
      await p.setViewportSize({ width, height }); await p.emulateMedia({ colorScheme: dark ? 'dark' : 'light' }); await delay(120);
      const card = await p.locator('.da-card').boundingBox();
      assert(card.x >= 0 && card.x + card.width <= width + .5 && card.y >= 0 && card.y + card.height <= height + .5, `${name}: the sheet does not fit the screen`);
      await p.locator('#da-close').scrollIntoViewIfNeeded();
      assert((await p.locator('#da-close').boundingBox()).height >= 40, `${name}: Done is too small to tap`);
      await p.locator('.da-card').evaluate((el) => (el.scrollTop = 0));
      if (out) await p.screenshot({ path: path.join(out, `${name}.png`) });
    }
    await p.setViewportSize({ width: 1366, height: 938 }); await p.emulateMedia({ colorScheme: 'light' });

    // Escape, Done and a tap outside all close it, and focus goes back to the button.
    await p.keyboard.press('Escape'); assert(await sheet.isHidden()); assert.equal(await p.evaluate(() => document.activeElement.id), 'credit');
    await credit.click(); await p.locator('#da-close').click(); assert(await sheet.isHidden());
    await credit.click(); await sheet.click({ position: { x: 8, y: 8 } }); assert(await sheet.isHidden());
    if (out) { await p.locator('.side-foot').screenshot({ path: path.join(out, 'credit-button.png') }); await p.emulateMedia({ colorScheme: 'dark' }); await p.locator('.side-foot').screenshot({ path: path.join(out, 'credit-button-dark.png') }); }
    console.log('PASS credit: button shown, sheet opens with both models and Desert Ant Labs links, fits four screen sizes, closes by Escape, Done and outside tap');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  if (hub.exitCode === null) { const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done; }
  fs.rmSync(home, { recursive: true, force: true });
}
