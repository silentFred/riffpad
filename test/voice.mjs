// Where voice notes are transcribed, on a scratch board (never the live one): the iPad is preferred,
// the hub accepts its transcript and serves the Voz SDK, and the desertant CLI is the fallback.
// The model itself (350 MB) is not loaded here.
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
const WAV = 'data:audio/wav;base64,' + Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(24), Buffer.from('data'), Buffer.alloc(804)]).toString('base64');
const sdk = fs.existsSync(path.join(root, 'node_modules/@desert-ant-labs/voz')) && fs.existsSync(path.join(root, 'node_modules/onnxruntime-web'));

async function withHub(extraEnv, fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-voice-'));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('RIFFPAD_')));
  const hub = spawn(process.execPath, ['bin/riffpad.js', 'serve'], { cwd: root, env: { ...clean, RIFFPAD_HOME: home, RIFFPAD_PORT: String(port), RIFFPAD_NO_HTTPS: '1', RIFFPAD_DESERTANT: path.join(home, 'no-desertant'), HOME: home, PATH: path.dirname(process.execPath), ...extraEnv(home) }, stdio: 'ignore' });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/status')).status === 401) break; } catch {} await delay(50); }
    const token = JSON.parse(fs.readFileSync(path.join(home, 'config.json'))).token, headers = { 'content-type': 'application/json', 'x-riffpad-token': token };
    await fn({ home, get: (p) => fetch(base + p, { headers }), post: async (b) => { const r = await fetch(base + '/api/transcribe', { method: 'POST', headers, body: JSON.stringify(b) }); return { status: r.status, ...(await r.json()) }; },
      status: async () => (await fetch(base + '/api/status', { headers })).json() });
  } finally { const done = new Promise((r) => hub.once('exit', r)); hub.kill(); await done; fs.rmSync(home, { recursive: true, force: true }); }
}

// No desertant on this computer: the iPad transcribes (when the SDK is installed).
await withHub(() => ({}), async ({ post, status, get, home }) => {
  const s = await status();
  if (!sdk) { assert.equal(s.voz, false); assert.equal((await post({ audio: WAV })).status, 501); return; }
  assert.equal(s.voice, 'browser'); assert.equal(s.voz, true);
  const ask = await post({ audio: WAV }); assert.equal(ask.status, 501); assert.equal(ask.browser, true);
  const transcript = { text: 'Make it wider. Then lower.', durationSec: 2.5, ms: 321, words: [['Make', 0.1, 0.3], ['it', 0.3, 0.4], ['wider.', 0.4, 0.9], ['Then', 1.2, 1.5], ['lower.', 1.5, 2.1]].map(([text, start, end]) => ({ text, start, end })) };
  const done = await post({ audio: WAV, transcript });
  assert.equal(done.status, 200); assert.equal(done.by, 'browser'); assert.equal(done.text, transcript.text); assert.equal(done.ms, 321);
  assert.deepEqual(done.words[2], [0.4, 0.9, 'wider.']);
  assert.deepEqual(done.sentences, [[0.1, 0.9, 'Make it wider.'], [1.2, 2.1, 'Then lower.']], 'sentences are rebuilt from the words');
  assert(fs.existsSync(done.audioPath) && done.audioPath.startsWith(home), 'the clip is kept on the hub');
  for (const bad of [{ text: 5, words: [] }, { text: 'x' }, { text: 'x'.repeat(20001), words: [] }]) assert.equal((await post({ audio: WAV, transcript: bad })).status, 400);
  // The SDK, its WebAssembly and the runtime are served by the hub, and nothing else from those folders.
  const js = await get('/vendor/voz/voz.js'); assert.equal(js.status, 200); assert.match(js.headers.get('content-type'), /javascript/); assert.match(await js.text(), /Voz/);
  assert.equal((await get('/vendor/voz/VozWeb.wasm')).status, 200);
  assert.equal((await get('/vendor/ort/ort-wasm-simd-threaded.asyncify.wasm')).status, 200);
  for (const p of ['/vendor/voz/..%2f..%2fpackage.json', '/vendor/ort/..%2fpackage.json', '/vendor/ort/ort.min.js.map', '/vendor/voz/nope.js']) assert.equal((await get(p)).status, 404, p);
});

// The iPad is preferred even when this computer has the CLI. The CLI is the fallback in auto mode,
// and `voice` can force one side or turn voice off.
const fakeCli = (home) => { const f = path.join(home, 'desertant'); fs.writeFileSync(f, `#!${process.execPath}\nconsole.log(JSON.stringify({ text: 'from the hub', durationSec: 1, words: [{ text: 'from', start: 0, end: 0.2 }], sentences: [{ text: 'from the hub', start: 0, end: 1 }] }));\n`); fs.chmodSync(f, 0o755); return f; };
if (sdk) await withHub((home) => ({ RIFFPAD_DESERTANT: fakeCli(home) }), async ({ post, status }) => {
  assert.equal((await status()).voice, 'browser', 'the iPad is preferred');
  const ask = await post({ audio: WAV }); assert.equal(ask.status, 501); assert.equal(ask.browser, true); assert.equal(ask.hubFallback, true);
  const r = await post({ audio: WAV, viaHub: true }); assert.equal(r.status, 200); assert.equal(r.by, 'hub'); assert.equal(r.text, 'from the hub');
});
await withHub((home) => ({ RIFFPAD_DESERTANT: fakeCli(home), RIFFPAD_VOICE: 'hub' }), async ({ post, status }) => {
  assert.equal((await status()).voice, 'hub');
  const r = await post({ audio: WAV }); assert.equal(r.status, 200); assert.equal(r.by, 'hub');
});
if (sdk) await withHub((home) => ({ RIFFPAD_DESERTANT: fakeCli(home), RIFFPAD_VOICE: 'browser' }), async ({ post, status }) => {
  assert.equal((await status()).voice, 'browser');
  const ask = await post({ audio: WAV }); assert.equal(ask.browser, true); assert.equal(ask.hubFallback, false);
  const no = await post({ audio: WAV, viaHub: true }); assert.equal(no.status, 501); assert(!no.browser, 'forced browser never falls back to the hub');
});
// The native iPad app transcribes on its own and sends its transcript in any mode but off, even when
// this computer has no CLI.
await withHub(() => ({ RIFFPAD_VOICE: 'hub' }), async ({ post }) => {
  const t = { text: 'Make it blue.', words: [{ text: 'Make', start: 0, end: 0.2 }, { text: 'it', start: 0.2, end: 0.3 }, { text: 'blue.', start: 0.3, end: 0.6 }], durationSec: 0.8, ms: 120, by: 'native' };
  const bare = await post({ audio: WAV }); assert.equal(bare.status, 501, 'no CLI and no transcript');
  const r = await post({ audio: WAV, transcript: t }); assert.equal(r.status, 200); assert.equal(r.by, 'native'); assert.equal(r.text, 'Make it blue.'); assert.equal(r.ms, 120);
  assert.deepEqual(r.sentences, [[0, 0.6, 'Make it blue.']]);
  const bad = await post({ audio: WAV, transcript: { text: 5 } }); assert.equal(bad.status, 400);
});
await withHub((home) => ({ RIFFPAD_DESERTANT: fakeCli(home), RIFFPAD_VOICE: 'off' }), async ({ post, status }) => {
  const s = await status(); assert.equal(s.voice, 'off'); assert.equal(s.voz, false);
  const r = await post({ audio: WAV }); assert.equal(r.status, 501); assert(!r.browser);
});
console.log(`PASS voice: iPad fallback hand-off and transcript checks${sdk ? '' : ' (SDK not installed: skipped)'}, SDK serving, iPad preferred with hub fallback in auto, forced hub, native app transcript, forced browser, off`);
