// The hub fetches the Shapes model for the page (`/vendor/da-model/shapes/<name>`). A name may be one
// folder deep (the SDK asks for `litert-int8/shapes.tflite`), and nothing else: no dot folders, no
// way out of the model folder. Checked without the network: every name here is refused before a fetch.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420, 7443].includes(port), 'Never use the live board');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-assets-'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RIFFPAD_')));
const hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], {
  cwd: root, stdio: 'ignore',
  env: { ...clean, RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1', RIFFPAD_NO_BONJOUR: '1', HOME: home, PATH: path.dirname(process.execPath) },
});
// Raw requests: fetch() would tidy `..` out of the path before it is sent.
const get = (rawPath, headers = {}) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: rawPath, headers }, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)); }).on('error', reject);
});
try {
  for (let i = 0; i < 100; i++) { try { if ((await get('/api/status')) === 401) break; } catch {} await delay(50); }
  const token = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).token;
  fs.writeFileSync(path.join(home, 'secret.txt'), 'x');
  const base = '/vendor/da-model/shapes/';
  for (const name of ['../secret.txt', '..%2Fsecret.txt', '../../config.json', 'litert-int8/../../config.json', '.git/config', 'a/.env', 'a/b/c.tflite', 'litert-int8/', '/etc/hosts', '']) {
    for (const h of [{}, { 'x-riffpad-token': token }]) {
      const s = await get(base + name, h);
      assert(s === 404 || s === 401, `${JSON.stringify(name)} must be refused, got ${s}`);
    }
  }
  assert(!fs.existsSync(path.join(home, 'models')) || !fs.readdirSync(path.join(home, 'models')).some((d) => fs.readdirSync(path.join(home, 'models', d)).length), 'nothing was fetched or written');
  console.log('PASS assets: the model proxy refuses dot folders, deeper paths and anything outside the model folder');
} finally {
  const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done;
  fs.rmSync(home, { recursive: true, force: true });
}
