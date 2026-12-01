// Pairing codes for the RiffPad iPad app, on a scratch board (never the live one): a code from an
// authenticated call gives the token once, wrong codes burn it, codes expire, guessing is limited,
// and the links carry a riffpad:// app link.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const base = `http://127.0.0.1:${port}`, delay = (ms) => new Promise((r) => setTimeout(r, ms));

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-pair-'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RIFFPAD_')));
const hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], {
  cwd: root, stdio: 'ignore',
  env: { ...clean, RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1', RIFFPAD_NO_BONJOUR: '1', RIFFPAD_PAIR_TTL_MS: '1500', HOME: home, PATH: path.dirname(process.execPath) },
});
try {
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/status')).status === 401) break; } catch {} await delay(50); }
  const token = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).token;
  const authed = { 'x-riffpad-token': token };
  const start = async (headers = authed) => { const r = await fetch(base + '/api/pair/start', { method: 'POST', headers }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
  const redeem = async (code) => { const r = await fetch(base + '/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, device: 'test iPad' }) }); return { status: r.status, ...(await r.json()) }; };
  const wrong = (c) => String((Number(c) + 1) % 1e6).padStart(6, '0');

  // Only someone with the token can make a code.
  assert.equal((await start({})).status, 401);
  assert.equal((await redeem('123456')).status, 403, 'no code active yet');

  // A code gives the token once.
  let c = await start();
  assert.equal(c.status, 200); assert.match(c.code, /^\d{6}$/); assert.equal(c.ttlSec, 2); assert.match(c.name, /^RiffPad on /);
  const ok = await redeem(c.code.slice(0, 3) + ' ' + c.code.slice(3));   // spaces as shown on screen are fine
  assert.equal(ok.status, 200); assert.equal(ok.token, token); assert.equal(ok.name, c.name); assert.match(ok.id, /^[0-9a-f]{12}$/); assert.equal(ok.id, c.id);
  assert.equal((await redeem(c.code)).status, 403, 'a code works once');

  // Five wrong tries burn the code, even for the right one after them.
  c = await start();
  for (let i = 0; i < 5; i++) assert.equal((await redeem(wrong(c.code))).status, 403);
  const burned = await redeem(c.code);
  assert.equal(burned.status, 403); assert.equal(burned.token, undefined);

  // A new code replaces the old one; codes expire.
  const old = await start(), fresh = await start();
  if (old.code !== fresh.code) assert.equal((await redeem(old.code)).status, 403, 'only the newest code works');
  await delay(1700);
  assert.equal((await redeem(fresh.code)).status, 403, 'expired');

  // Ten wrong codes a minute in all, then even the right code waits.
  c = await start();
  let limited = 0;
  for (let i = 0; i < 4; i++) { const r = await redeem(wrong(c.code)); if (r.status === 429) limited++; }
  const last = await redeem(c.code);
  assert(last.status === 429 || limited > 0, 'guessing is rate limited');

  // Links carry an app link with the token and the hub's name.
  const s = await (await fetch(base + '/api/status', { headers: authed })).json();
  const app = s.links.find((l) => l.app)?.app;
  if (app) {
    const u = new URL(app);
    assert.equal(u.protocol, 'riffpad:'); assert.equal(u.searchParams.get('t'), token); assert.match(u.searchParams.get('name'), /^RiffPad on /); assert.equal(u.searchParams.get('id'), ok.id);
  }
  console.log(`PASS pair: code needs the token, works once, burns after 5 wrong tries, expires, newest code only, guessing limited${app ? ', app link in links' : ' (no network address: app link not checked)'}`);
} finally {
  const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done;
  fs.rmSync(home, { recursive: true, force: true });
}
