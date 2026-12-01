// The RiffPad hub: one long-lived HTTP + WebSocket server.
// - Serves the iPad web app (web/) and three.js from node_modules.
// - Holds the board: items the agent (or the user) put up, agent marks, user feedback.
// - Agent side talks REST (via the MCP bridge). iPad side talks WebSocket + REST.
import http from 'node:http';
import { createAgentDelivery, validThreadId } from './agent-delivery.js';
import { createRiffAgents } from './riff-agent.js';
import { glbNodes, applyNodePatch, MAX_PATCH_BYTES } from './model-patches.js';
import https from 'node:https';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { ensureTls, CA_CRT } from './tls.js';
import { SHAPES_DIR, LITERT_WASM_DIR, SHAPES_BUNDLE, shapesAvailable, ensureShapesBundle, warmCompression, serveCompressed, modelFile, VOZ_DIR, VOZ_BUNDLE_DIR, ORT_DIR, vozBrowserAvailable, ensureVozBundle } from './assets.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Bonjour } from 'bonjour-service';
import { loadConfig, reachableAddresses, STATE_DIR, FILES_DIR } from './config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(ROOT, 'web');
const THREE_DIR = packageDir('three');
const BVH_DIR = packageDir('three-mesh-bvh');

// Root folder of an installed package (works even when package.json is not exported).
function packageDir(name) {
  let d = path.dirname(fileURLToPath(import.meta.resolve(name)));
  while (d !== path.dirname(d)) {
    const pj = path.join(d, 'package.json');
    if (fs.existsSync(pj) && JSON.parse(fs.readFileSync(pj, 'utf8')).name === name) return d;
    d = path.dirname(d);
  }
  throw new Error(`cannot find package ${name}`);
}
const STATE_FILE = path.join(STATE_DIR, 'state.json');
// Tablets reload themselves when the web app on disk is newer than what they run.
const webVersion = () => String(Math.max(...fs.readdirSync(WEB_DIR).map((f) => fs.statSync(path.join(WEB_DIR, f)).mtimeMs)).toFixed(0));
const MAX_BODY = 250 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.stl': 'model/stl', '.obj': 'text/plain', '.ply': 'application/octet-stream',
};
const MODEL_FORMATS = ['glb', 'gltf', 'stl', 'obj', 'ply'];
const IMAGE_FORMATS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'];

export function startHub() {
  const cfg = loadConfig();
  const state = loadState();
  const modelIndexes = new Map();
  const waiters = new Set(); // long-poll feedback waiters

  function saveState() {
    fs.writeFileSync(STATE_FILE + '.tmp', JSON.stringify(state, null, 1));
    fs.renameSync(STATE_FILE + '.tmp', STATE_FILE);
  }

  function modelIndex(item) {
    if (item.format !== 'glb') throw Error('Incremental updates require a GLB with stable node IDs');
    if (!modelIndexes.has(item.id)) {
      const read = src => fs.readFileSync(path.join(FILES_DIR, path.basename(src)));
      let nodes = glbNodes(read(item.src));
      for (const patch of item.modelPatches || []) nodes = applyNodePatch(nodes, patch.src ? glbNodes(read(patch.src), true) : new Map(), patch.removeNodeIds);
      modelIndexes.set(item.id, nodes);
    }
    return modelIndexes.get(item.id);
  }

  // ---------- auth ----------
  function tokenOf(req, url) {
    const h = req.headers['x-riffpad-token'];
    if (h) return h;
    const q = url.searchParams.get('t');
    if (q) return q;
    const m = /(?:^|;\s*)riffpad=([^;]+)/.exec(req.headers.cookie || '');
    return m ? decodeURIComponent(m[1]) : null;
  }
  const authed = (req, url) => {
    const t = tokenOf(req, url);
    return !!t && t.length === cfg.token.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(cfg.token));
  };

  // ---------- helpers ----------
  const send = (res, code, body, headers = {}) => {
    const isBuf = Buffer.isBuffer(body) || typeof body === 'string';
    res.writeHead(code, { 'content-type': isBuf ? 'text/plain; charset=utf-8' : 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(isBuf ? body : JSON.stringify(body));
  };
  const readJson = (req) => new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
  const serveFile = (res, file, extraHeaders = {}) => {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, 'not found');
      res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, ...extraHeaders });
      fs.createReadStream(file).pipe(res);
    });
  };
  const safeJoin = (base, rel) => {
    const p = path.resolve(base, '.' + path.posix.normalize('/' + rel));
    return p.startsWith(base + path.sep) || p === base ? p : null;
  };
  const newId = () => Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const storeData = (id, ext, buf) => {
    const name = `${id}.${ext}`;
    fs.writeFileSync(path.join(FILES_DIR, name), buf);
    return name;
  };
  const decodeData = (s) => Buffer.from(String(s).replace(/^data:[^,]*,/, ''), 'base64');
  const publicItem = (it) => ({ ...it, feedback: state.feedback.filter((f) => f.itemId === it.id).map(publicFeedback) });

  // ---------- board item management: pin, archive, delete ----------
  // Archived items leave the main list but keep their files and feedback; delete removes both.
  // Age-based tidying never touches a pinned item, one with unread feedback or one an agent waits on.
  const lastActivity = (it) => Math.max(Date.parse(it.createdAt) || 0, Date.parse(it.restoredAt || 0) || 0,
    ...state.feedback.filter((f) => f.itemId === it.id).map((f) => Date.parse(f.createdAt) || 0));
  const busy = (it) => it.pinned || state.feedback.some((f) => f.itemId === it.id && !f.consumed) ||
    [...waiters].some((w) => w.itemId === it.id);
  const fileOf = (src) => src && path.join(FILES_DIR, path.basename(String(src)));
  function deleteItem(id) {
    const it = state.items.find((i) => i.id === id);
    if (!it) return false;
    const files = [it.src, ...(it.modelPatches || []).map((p) => p.src)];
    for (const f of state.feedback.filter((x) => x.itemId === id)) {
      files.push(f.image);
      for (const v of f.voice || []) files.push(v.audioUrl, v.audio_path, v.audioPath);
    }
    for (const f of files.filter(Boolean)) { const p = fileOf(f); if (p.startsWith(FILES_DIR + path.sep)) fs.rmSync(p, { force: true }); }
    modelIndexes.delete(id);
    state.items = state.items.filter((i) => i.id !== id);
    state.feedback = state.feedback.filter((f) => f.itemId !== id);
    state.activity = state.activity.filter((e) => e.itemId !== id);
    return true;
  }
  function manageItems({ action, ids, olderThanDays }) {
    if (!['archive', 'restore', 'pin', 'unpin', 'delete'].includes(action)) throw Object.assign(Error('action must be archive, restore, pin, unpin or delete'), { status: 400 });
    let targets;
    if (Array.isArray(ids) && ids.length) {
      targets = state.items.filter((i) => ids.includes(i.id));
      if (targets.length !== new Set(ids).size) throw Object.assign(Error('No such item'), { status: 404 });
    } else if (Number.isFinite(olderThanDays) && olderThanDays >= 0) {
      if (!['archive', 'delete'].includes(action)) throw Object.assign(Error('older_than_days works with archive or delete'), { status: 400 });
      const cut = Date.now() - olderThanDays * 86400000;
      // by age: archive only active items; delete only archived ones (archive first, delete later)
      targets = state.items.filter((i) => !busy(i) && lastActivity(i) < cut && (action === 'archive' ? !i.archivedAt : !!i.archivedAt));
    } else throw Object.assign(Error('Give item ids or older_than_days'), { status: 400 });
    const now = new Date().toISOString(), done = [];
    for (const it of targets) {
      if (action === 'delete') { if (deleteItem(it.id)) done.push(it.id); continue; }
      if (action === 'archive' && !it.archivedAt) { it.archivedAt = now; delete it.restoredAt; done.push(it.id); }
      if (action === 'restore' && it.archivedAt) { delete it.archivedAt; it.restoredAt = now; done.push(it.id); }
      if (action === 'pin' && !it.pinned) { it.pinned = true; delete it.archivedAt; done.push(it.id); }
      if (action === 'unpin' && it.pinned) { delete it.pinned; done.push(it.id); }
    }
    if (done.length) { saveState(); pushItems(); if (action === 'delete') broadcast({ type: 'activity', entries: state.activity }); }
    return done;
  }
  const publicFeedback = (f) => ({ ...f, imageUrl: f.image ? `/files/${f.image}` : null });

  // ---------- websocket ----------
  const server = http.createServer(handle);
  const httpsPort = Number(process.env.RIFFPAD_HTTPS_PORT || cfg.httpsPort || cfg.port + 23);
  const tls = process.env.RIFFPAD_NO_HTTPS ? null : ensureTls(cfg.port);
  const secure = tls ? https.createServer(tls, handle) : null;
  const wss = new WebSocketServer({ noServer: true });
  const onUpgrade = (req, sock, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws' || !authed(req, url)) { sock.destroy(); return; }
    wss.handleUpgrade(req, sock, head, (ws) => wss.emit('connection', ws, req));
  };
  server.on('upgrade', onUpgrade);
  secure?.on('upgrade', onUpgrade);
  const links = () => reachableAddresses(cfg.port).map((a) => {
    const host = new URL(a.url).hostname;
    // app: opens the RiffPad iPad app paired (same token as the http link).
    return { iface: a.iface, http: `http://${host}:${cfg.port}`, https: secure ? `https://${host}:${httpsPort}` : null,
      app: `riffpad://${host.includes(':') ? `[${host}]` : host}:${cfg.port}/?t=${cfg.token}&name=${encodeURIComponent(serviceName(cfg.port))}&id=${hubId(cfg.token)}` };
  });

  // ---------- transcription (Desert Ant voz, run as a CLI) ----------
  const vozBin = [process.env.RIFFPAD_DESERTANT, 'desertant', path.join(os.homedir(), '.local/bin/desertant')].filter(Boolean)
    .find((b) => b.includes('/') ? fs.existsSync(b) : process.env.PATH?.split(':').some((d) => fs.existsSync(path.join(d, b))));
  // Where a voice note is transcribed: 'browser' (Voz SDK on the iPad, preferred), 'hub' (desertant
  // CLI on this computer) or 'off'. In auto mode the hub CLI is the fallback when the iPad cannot.
  const voiceWant = () => process.env.RIFFPAD_VOICE || cfg.voice || 'auto';
  const voiceMode = () => {
    const want = voiceWant();
    if (want === 'off') return 'off';
    if (want === 'hub') return 'hub';
    return vozBrowserAvailable() ? 'browser' : 'hub';
  };
  const hubFallback = () => voiceWant() === 'auto' && !!vozBin;
  const voiceReady = () => { const m = voiceMode(); return m === 'browser' || (m === 'hub' && !!vozBin); };
  // A transcript made on the iPad, checked and put in the same shape as the CLI's.
  const clientTranscript = (t) => {
    if (!t || typeof t.text !== 'string' || t.text.length > 20000 || !Array.isArray(t.words) || t.words.length > 20000) throw Object.assign(new Error('Invalid transcript'), { status: 400 });
    const words = t.words.map((w) => ({ text: String(w.text ?? '').slice(0, 80), start: Number(w.start), end: Number(w.end) })).filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start);
    const sentences = []; let cur = null;
    for (const w of words) {
      if (!cur) cur = { start: w.start, end: w.end, text: w.text }; else { cur.end = w.end; cur.text += ' ' + w.text; }
      if (/[.!?…]["')\]]?$/.test(w.text)) { sentences.push(cur); cur = null; }
    }
    if (cur) sentences.push(cur);
    const durationSec = Number.isFinite(Number(t.durationSec)) ? Number(t.durationSec) : (words.at(-1)?.end ?? 0);
    return { text: t.text, words, sentences, durationSec };
  };
  let vozQueue = Promise.resolve();
  const transcribe = (file) => {
    const run = () => new Promise((resolve, reject) => {
      const p = spawn(vozBin, ['voz', file, '--json', '--quiet', '--no-color'], { env: { ...process.env, DESERTANT_NO_UPDATE_CHECK: '1' } });
      let out = '', err = '';
      const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('voz timed out')); }, 180000);
      p.stdout.on('data', (d) => { out += d; });
      p.stderr.on('data', (d) => { err += d; });
      p.on('error', (e) => { clearTimeout(timer); reject(e); });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error((err.trim().split('\n').pop() || `voz exited ${code}`).slice(0, 300)));
        try { resolve(JSON.parse(out)); } catch { reject(new Error('voz returned no JSON')); }
      });
    });
    const job = vozQueue.then(run, run);
    vozQueue = job.catch(() => {});
    return job;
  };
  // Remote control: the agent sends a command, the hub forwards it to the
  // most recently active tablet and waits for that tablet's reply.
  const pendingCtl = new Map(); // id -> { resolve, timer }
  let seq = 0;
  wss.on('connection', (ws, req) => {
    ws.isAlive = true; ws.visible = true; ws.lastActive = Date.now(); ws.info = { ua: req.headers['user-agent'] || '' };
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'hello') { ws.info = { ...ws.info, ...m.info }; ws.lastActive = Date.now(); }
      else if (m.type === 'active') { ws.visible = m.visible !== false; ws.lastActive = Date.now(); }
      else if (m.type === 'opened') { ws.openItem = m.itemId; }
      else if (m.type === 'rendered') { ws.openItem = m.itemId; renderedReport(m); }
      else if (m.type === 'reply' && pendingCtl.has(m.id)) {
        const p = pendingCtl.get(m.id); pendingCtl.delete(m.id); clearTimeout(p.timer); p.resolve(m);
      }
    });
    ws.send(JSON.stringify({ type: 'hello', version: webVersion(), voice: voiceMode(), dalApiKey: process.env.RIFFPAD_DAL_API_KEY || cfg.desertAntKey || '' }));
    ws.send(JSON.stringify({ type: 'items', items: state.items.map(publicItem) }));
    ws.send(JSON.stringify(waitingMsg()));
    ws.send(JSON.stringify({ type: 'activity', entries: state.activity }));
  });
  // Render receipts: the tablet reports when an item (revision 0) or a model
  // patch has finished rendering, or failed. Show/update calls wait for it, so
  // agents get a definite answer and never need to check the tablet themselves.
  const renderWaiters = new Set();
  function renderedReport(m) {
    for (const w of [...renderWaiters]) {
      if (w.itemId !== m.itemId || (m.revision ?? 0) < w.revision) continue;
      renderWaiters.delete(w); clearTimeout(w.timer);
      w.resolve({ ok: m.ok !== false, ...(m.error ? { error: String(m.error).slice(0, 300) } : {}), ms: Date.now() - w.t0 });
    }
  }
  function waitRendered(itemId, revision, ms) {
    return new Promise((resolve) => {
      const w = { itemId, revision, resolve, t0: Date.now() };
      w.timer = setTimeout(() => { renderWaiters.delete(w); resolve({ ok: null, timedOut: true, ms }); }, ms);
      renderWaiters.add(w);
    });
  }
  const viewersOf = (itemId) => [...wss.clients].filter((c) => c.readyState === 1 && c.openItem === itemId).length;
  const pickClient = () => [...wss.clients].filter((c) => c.readyState === 1)
    .sort((a, b) => (b.visible - a.visible) || (b.lastActive - a.lastActive))[0];
  function control(cmd, timeoutMs = 20000) {
    const ws = pickClient();
    if (!ws) return Promise.resolve({ ok: false, error: 'no tablet connected' });
    const id = ++seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pendingCtl.delete(id); resolve({ ok: false, error: 'tablet did not answer (page asleep or an old version: reload it)' }); }, timeoutMs);
      pendingCtl.set(id, { resolve, timer });
      ws.send(JSON.stringify({ type: 'control', id, cmd }));
    });
  }
  setInterval(() => {
    for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
  }, 20000).unref();
  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const ws of wss.clients) if (ws.readyState === 1) ws.send(s); };
  const pushItems = (focusId) => {
    broadcast({ type: 'items', items: state.items.map(publicItem) });
    if (focusId) broadcast({ type: 'focus', id: focusId });
  };

  const delivery = createAgentDelivery({ state, save: saveState, publish: pushItems });
  // Hub-side agent progress (same store and rules as POST /api/activity).
  function addActivity({ agent = 'Agent', status = 'working', itemId = null, updateId, message }) {
    const existing = updateId && state.activity.find((e) => e.updateId === updateId && e.agent === agent);
    const at = new Date().toISOString();
    const entry = existing || { id: newId(), createdAt: at, agent, itemId, ...(updateId ? { updateId } : {}) };
    Object.assign(entry, { message: String(message).slice(0, 6000), status, updatedAt: at });
    state.activity = state.activity.filter((e) => e.id !== entry.id); state.activity.push(entry); state.activity = state.activity.slice(-200);
    saveState(); broadcast({ type: 'activity', entries: state.activity });
    return entry;
  }
  const riff = createRiffAgents({ state, save: saveState, publish: pushItems, activity: addActivity, home: STATE_DIR, port: cfg.port,
    claudeConfigDir: process.env.RIFFPAD_CLAUDE_CONFIG_DIR || cfg.claudeConfigDir || null });
  server.on('close', () => riff.stopAll()); process.on('exit', () => riff.stopAll());
  delivery.kick();
  // Auto-archive: items untouched for RIFFPAD_AUTO_ARCHIVE_DAYS (config autoArchiveDays, default 7;
  // 0 turns it off) leave the main list. Archive is reversible; nothing is deleted automatically.
  const autoDays = Number(process.env.RIFFPAD_AUTO_ARCHIVE_DAYS ?? cfg.autoArchiveDays ?? 7);
  const autoArchive = () => { if (autoDays > 0) try { manageItems({ action: 'archive', olderThanDays: autoDays }); } catch (e) { console.error('auto-archive:', e.message); } };
  setTimeout(autoArchive, 5000).unref();
  setInterval(autoArchive, 3600000).unref();
  server.on('close', () => delivery.stop());

  // ---------- feedback long poll ----------
  const waitingMsg = () => ({ type: 'waiting', items: [...waiters].map((w) => w.itemId || '*') });
  const pushWaiting = () => broadcast(waitingMsg());
  function pendingFeedback(itemId) {
    return state.feedback.filter((f) => !f.consumed && (!itemId || f.itemId === itemId));
  }
  function takeFeedback(itemId) {
    const list = pendingFeedback(itemId);
    for (const f of list) { f.consumed = true; delivery.read(f); }
    if (list.length) { saveState(); pushItems(); }
    return list.map((f) => ({ ...publicFeedback(f), imagePath: f.image ? path.join(FILES_DIR, f.image) : null, item: state.items.find((i) => i.id === f.itemId) || null }));
  }
  // Non-consuming watch for push delivery (Claude Code channels): a bridge asks
  // "any unread Send after this time?" and holds the request open until one arrives.
  const watchers = new Set();
  const unreadSince = (after) => state.feedback.filter((f) => !f.consumed && f.createdAt > after)
    .map((f) => { const it = state.items.find((i) => i.id === f.itemId); return { id: f.id, itemId: f.itemId, createdAt: f.createdAt, note: (f.note || '').slice(0, 2000), title: it?.title || '', kind: it?.kind || '', codex: !!it?.agentConnection || !!it?.riffAgent }; });
  function wakeWatchers() { for (const w of [...watchers]) { watchers.delete(w); clearTimeout(w.timer); w.resolve(); } }
  function wakeWaiters() {
    for (const w of [...waiters]) {
      if (pendingFeedback(w.itemId).length) { waiters.delete(w); clearTimeout(w.timer); w.resolve(); }
    }
    pushWaiting();
  }

  // Deletes cannot be undone, so the hub log records who asked: the tablet (a cookie) or an agent (the token header).
  const audit = (req, what) => console.log(`${new Date().toISOString()} ${what} | from ${req.socket.remoteAddress} via ${req.headers['x-riffpad-token'] ? 'agent/API token' : 'tablet cookie'} | ${String(req.headers['user-agent'] || '').slice(0, 80)}`);

  // ---------- routes ----------
  // ---------- pairing codes ----------
  // The iPad app finds this hub by Bonjour, then the user types a code shown on this computer
  // (`riffpad pair`, or riffpad_connect for the agent). A code works once and lives 2 minutes;
  // 5 wrong tries burn it and wrong codes overall are limited to 10 a minute.
  const PAIR_TTL = Number(process.env.RIFFPAD_PAIR_TTL_MS) || 120000;
  let pairing = null;
  const pairFailures = [];
  const newPairCode = () => {
    pairing = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expires: Date.now() + PAIR_TTL, tries: 0 };
    return { code: pairing.code, expiresAt: new Date(pairing.expires).toISOString(), ttlSec: Math.round(PAIR_TTL / 1000), name: serviceName(cfg.port), id: hubId(cfg.token) };
  };
  const redeemPairCode = (code, device) => {
    const now = Date.now();
    while (pairFailures.length && now - pairFailures[0] > 60000) pairFailures.shift();
    if (pairFailures.length >= 10) return [429, { error: 'Too many wrong codes. Wait a minute, then try again.' }];
    const fail = (error) => { pairFailures.push(now); return [403, { error }]; };
    if (!pairing || now > pairing.expires) { pairing = null; return fail('No pairing code is active. Run `riffpad pair` on your computer for a new one.'); }
    const given = Buffer.from(String(code ?? '').replace(/\D/g, '').padEnd(6, ' ').slice(0, 6)), want = Buffer.from(pairing.code);
    if (!crypto.timingSafeEqual(given, want)) {
      if (++pairing.tries >= 5) pairing = null;
      return fail(pairing ? 'That code is not right.' : 'That code is not right, and it is used up. Run `riffpad pair` for a new one.');
    }
    pairing = null;
    console.log(`riffpad: paired ${String(device || 'a device').slice(0, 60)} with a code`);
    return [200, { token: cfg.token, name: serviceName(cfg.port), id: hubId(cfg.token) }];
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      // Static app. Visiting /?t=TOKEN sets a cookie so images and the socket authenticate.
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
        const t = url.searchParams.get('t');
        if (t) {
          if (!authed(req, url)) return send(res, 403, 'bad token');
          res.writeHead(302, { location: '/', 'set-cookie': `riffpad=${encodeURIComponent(t)}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly` });
          return res.end();
        }
        if (!authed(req, url)) return send(res, 401, 'RiffPad: open the link with ?t=<token> (run `riffpad url` or ask the agent for riffpad_connect)');
        return serveFile(res, path.join(WEB_DIR, 'index.html'), { 'cache-control': 'no-store' });
      }
      if (req.method === 'GET' && p.startsWith('/app/')) {
        const f = safeJoin(WEB_DIR, p.slice(5));
        return f ? serveFile(res, f, { 'cache-control': 'no-cache' }) : send(res, 404, 'nf');
      }
      if (req.method === 'GET' && p.startsWith('/vendor/three/')) {
        const f = safeJoin(THREE_DIR, p.slice('/vendor/three/'.length));
        return f ? serveFile(res, f, { 'cache-control': 'public, max-age=86400' }) : send(res, 404, 'nf');
      }
      if (req.method === 'GET' && p.startsWith('/vendor/bvh/')) {
        const f = safeJoin(BVH_DIR, p.slice('/vendor/bvh/'.length));
        return f ? serveFile(res, f, { 'cache-control': 'public, max-age=86400' }) : send(res, 404, 'nf');
      }
      // The CA certificate is public. The tablet installs it once to trust HTTPS.
      if (req.method === 'GET' && (p === '/ca.crt' || p === '/riffpad-ca.crt')) {
        if (!secure) return send(res, 404, 'HTTPS is disabled on this hub');
        return serveFile(res, CA_CRT, { 'content-type': 'application/x-x509-ca-cert', 'content-disposition': 'attachment; filename="riffpad-ca.crt"' });
      }
      // Shape snapping (Desert Ant Shapes SDK, built from node_modules; see scripts/build-shapes.mjs).
      if (req.method === 'GET' && p === '/vendor/shapes/shapes.js') {
        if (!shapesAvailable() || !(await ensureShapesBundle())) return send(res, 404, 'shapes SDK not installed');
        return serveCompressed(req, res, SHAPES_BUNDLE, MIME['.js']);
      }
      if (req.method === 'GET' && p === '/vendor/shapes/ShapesWeb.wasm') return serveCompressed(req, res, path.join(SHAPES_DIR, 'ShapesWeb.wasm'), 'application/wasm');
      if (req.method === 'GET' && p.startsWith('/vendor/litert/')) {
        const f = safeJoin(LITERT_WASM_DIR, p.slice('/vendor/litert/'.length));
        if (!f) return send(res, 404, 'nf');
        return serveCompressed(req, res, f, f.endsWith('.wasm') ? 'application/wasm' : MIME['.js']);
      }
      // In-browser voice transcription (Desert Ant Voz SDK; see scripts/build-voz.mjs).
      if (req.method === 'GET' && p.startsWith('/vendor/voz/')) {
        if (!vozBrowserAvailable()) return send(res, 404, 'voz SDK not installed');
        const name = p.slice('/vendor/voz/'.length);
        if (name === 'VozWeb.wasm') return serveCompressed(req, res, path.join(VOZ_DIR, name), 'application/wasm');
        const f = (await ensureVozBundle()) && /^[\w.-]+\.js$/.test(name) ? safeJoin(VOZ_BUNDLE_DIR, name) : null;
        if (!f) return send(res, 404, 'nf');
        return serveCompressed(req, res, f, MIME['.js']);
      }
      if (req.method === 'GET' && p.startsWith('/vendor/ort/')) {
        const f = vozBrowserAvailable() && /^[\w.-]+\.(wasm|mjs)$/.test(p.slice('/vendor/ort/'.length)) ? safeJoin(ORT_DIR, p.slice('/vendor/ort/'.length)) : null;
        if (!f) return send(res, 404, 'nf');
        return serveCompressed(req, res, f, f.endsWith('.wasm') ? 'application/wasm' : MIME['.js']);
      }
      if (req.method === 'GET' && p.startsWith('/vendor/da-model/shapes/')) {
        try { return serveFile(res, await modelFile(p.slice('/vendor/da-model/shapes/'.length)), { 'cache-control': 'public, max-age=604800' }); }
        catch (e) { return send(res, e.status || 502, String(e.message)); }
      }
      if (req.method === 'GET' && p === '/manifest.webmanifest') return serveFile(res, path.join(WEB_DIR, 'manifest.webmanifest'));

      if (req.method === 'POST' && p === '/api/pair') {
        const b = await readJson(req);
        const [code, body] = redeemPairCode(b.code, b.device);
        return send(res, code, body);
      }

      if (!authed(req, url)) return send(res, 401, { error: 'unauthorized' });
      if (req.method === 'POST' && p === '/api/pair/start') return send(res, 200, newPairCode());

      if (req.method === 'GET' && p.startsWith('/files/')) {
        const f = safeJoin(FILES_DIR, p.slice(7));
        return f ? serveFile(res, f, { 'cache-control': 'private, max-age=31536000, immutable' }) : send(res, 404, 'nf');
      }
      if (req.method === 'GET' && p === '/api/status') {
        return send(res, 200, { ok: true, id: hubId(cfg.token), name: serviceName(cfg.port), dalApiKey: process.env.RIFFPAD_DAL_API_KEY || cfg.desertAntKey || '', pid: process.pid, clients: wss.clients.size, items: state.items.length, pendingFeedback: pendingFeedback().length, urls: reachableAddresses(cfg.port), links: links(), voz: voiceReady(), voice: voiceMode(), shapes: shapesAvailable() });
      }
      if (req.method === 'GET' && p === '/api/links') {
        return send(res, 200, { links: links().map((l) => ({ ...l, httpsWithToken: l.https && `${l.https}/?t=${cfg.token}` })), caUrl: secure ? '/ca.crt' : null, voz: voiceReady(), voice: voiceMode() });
      }
      // Tablet uploads a voice note; voz turns it into text with word timings.
      if (req.method === 'POST' && p === '/api/transcribe') {
        const b = await readJson(req);
        // `viaHub`: the iPad tried and could not (no memory, download failed): use the CLI here, in auto mode.
        const mode = b.viaHub && voiceMode() === 'browser' && hubFallback() ? 'hub' : voiceMode();
        if (mode === 'off') return send(res, 501, { error: 'Voice notes are turned off (riffpad config voice auto)' });
        // The iPad transcribes when this computer cannot (or is told not to): it asks first, gets
        // `browser: true`, transcribes, and posts the clip again with its transcript.
        if (mode === 'browser' && !b.transcript) return send(res, 501, { error: b.viaHub ? 'The iPad could not transcribe, and this computer has no desertant CLI to fall back on' : 'Transcribe on the iPad', browser: !b.viaHub, hubFallback: hubFallback() });
        // A client that transcribes on its own (the native iPad app) sends its transcript in any mode.
        const byClient = mode === 'browser' || !!b.transcript;
        if (!byClient && !vozBin) return send(res, 501, { error: 'desertant is not installed on the hub machine' });
        if (!b.audio) return send(res, 400, { error: 'audio (data URL) required' });
        const mime = (/^data:([^;,]+)/.exec(b.audio) || [])[1] || b.mime || 'audio/mp4';
        const ext = { 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' }[mime.split(';')[0]] || 'm4a';
        const id = newId();
        const name = storeData(id, ext, decodeData(b.audio));
        const file = path.join(FILES_DIR, name);
        const t0 = Date.now();
        let r; try { r = byClient ? clientTranscript(b.transcript) : await transcribe(file); }
        catch (e) { if (e.status === 400) { fs.rmSync(file, { force: true }); return send(res, 400, { error: e.message }); } throw e; }
        if (byClient) console.log(`voice: ${b.transcript.by === 'native' ? 'iPad app' : 'browser'} transcribed ${Number(r.durationSec || 0).toFixed(1)} s in ${Math.round(Number(b.transcript.ms) || 0)} ms${b.transcript.loadMs ? ` (model loaded in ${Math.round(b.transcript.loadMs)} ms)` : ''}`);
        return send(res, 200, {
          id, audioUrl: `/files/${name}`, audioPath: file, text: (r.text || '').trim(), durationSec: r.durationSec,
          words: (r.words || []).map((w) => [Math.round(w.start * 100) / 100, Math.round(w.end * 100) / 100, w.text]),
          sentences: (r.sentences || []).map((x) => [Math.round(x.start * 100) / 100, Math.round(x.end * 100) / 100, x.text]),
          ms: byClient ? Math.round(Number(b.transcript.ms) || 0) : Date.now() - t0, by: byClient ? (b.transcript.by === 'native' ? 'native' : 'browser') : 'hub',
        });
      }
      // Public agent progress, independent of feedback consumption or item focus.
      if (req.method === 'GET' && p === '/api/activity') return send(res, 200, { entries: state.activity });
      if (req.method === 'POST' && p === '/api/activity') {
        const a = await readJson(req);
        const agent = a.agent === undefined ? 'Agent' : a.agent;
        const status = a.status === undefined ? 'working' : a.status;
        if (typeof a.message !== 'string' || !a.message.trim() || a.message.length > 6000 ||
            typeof agent !== 'string' || !agent.trim() || agent.length > 80 ||
            !['working', 'waiting', 'done', 'error'].includes(status) ||
            (a.updateId !== undefined && (typeof a.updateId !== 'string' || !a.updateId.trim() || a.updateId.length > 80))) {
          return send(res, 400, { error: 'Invalid agent update: message 1–6000 characters, agent/updateId 1–80, status working/waiting/done/error.' });
        }
        if (a.itemId !== undefined && !state.items.some(it => it.id === a.itemId)) return send(res, 404, { error: 'No such item' });
        const existing = a.updateId && state.activity.find(e => e.updateId === a.updateId && e.agent === agent.trim());
        if (existing && (existing.itemId || null) !== (a.itemId || null)) return send(res, 409, { error: 'An update cannot move between items; use a new updateId.' });
        const now = new Date().toISOString();
        const entry = existing || { id: newId(), createdAt: now, agent: agent.trim(), itemId: a.itemId || null, ...(a.updateId ? { updateId: a.updateId } : {}) };
        Object.assign(entry, { message: a.message.trim(), status, updatedAt: now });
        state.activity = state.activity.filter(e => e.id !== entry.id);
        state.activity.push(entry);
        state.activity = state.activity.slice(-200);
        saveState();
        broadcast({ type: 'activity', entries: state.activity });
        return send(res, existing ? 200 : 201, { entry });
      }

      if (req.method === 'GET' && p === '/api/items') return send(res, 200, { items: state.items.map(publicItem) });

      // Agent (or user) puts something on the board.
      if (req.method === 'POST' && p === '/api/items') {
        const b = await readJson(req);
        const kind = b.kind || 'image';
        if (!['image', 'model', 'blank'].includes(kind)) return send(res, 400, { error: 'kind must be image, model or blank' });
        const id = newId();
        const item = { id, kind, from: b.from === 'user' ? 'user' : 'agent', title: b.title || '', message: b.message || '', createdAt: new Date().toISOString(), marks: [] };
        if (kind !== 'blank') {
          const ext = String(b.format || path.extname(b.filename || '').slice(1) || '').toLowerCase();
          const ok = kind === 'model' ? MODEL_FORMATS : IMAGE_FORMATS;
          if (!ok.includes(ext)) return send(res, 400, { error: `format must be one of ${ok.join(', ')}` });
          if (!b.data) return send(res, 400, { error: 'data (base64) required' });
          item.format = ext;
          item.src = `/files/${storeData(id, ext, decodeData(b.data))}`;
          if (b.width && b.height) { item.width = b.width; item.height = b.height; }
          if (kind === 'model' && b.upAxis) item.upAxis = b.upAxis;
        } else {
          item.width = b.width || 1600; item.height = b.height || 1200; item.background = b.background || '#ffffff';
        }
        if (Array.isArray(b.marks)) item.marks = b.marks;
        if (typeof b.riffSession === 'string') riff.inherit(item, b.riffSession);
        state.items.unshift(item);
        saveState();
        // Wait for the tablet to render it (it switches to new items), so the agent knows.
        const live = b.focus !== false && wss.clients.size > 0;
        const rendered = live ? waitRendered(id, 0, kind === 'model' ? 90000 : 30000) : null;
        pushItems(b.focus === false ? null : id);
        return send(res, 200, { item, rendered: rendered ? await rendered : null, clients: wss.clients.size });
      }

      let m;
      if ((m = /^\/api\/items\/([\w-]+)\/model-nodes$/.exec(p)) && req.method === 'GET') {
        const item = state.items.find(i => i.id === m[1]);
        if (!item || item.kind !== 'model') return send(res, 404, { error: 'No such model' });
        try {
          const query = (url.searchParams.get('query') || '').toLowerCase();
          const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
          const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
          const nodes = [...modelIndex(item).values()].filter(n => !query || (n.id + ' ' + n.name).toLowerCase().includes(query));
          return send(res, 200, { itemId: item.id, revision: item.modelRevision || 0, total: nodes.length, nodes: nodes.slice(offset, offset + limit) });
        } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if ((m = /^\/api\/items\/([\w-]+)\/model-patches$/.exec(p)) && req.method === 'POST') {
        const item = state.items.find(i => i.id === m[1]);
        if (!item || item.kind !== 'model') return send(res, 404, { error: 'No such model' });
        const b = await readJson(req);
        if (!Number.isInteger(b.expectedRevision) || b.expectedRevision !== (item.modelRevision || 0)) return send(res, 409, { error: 'Model revision changed; read model-nodes before retrying' });
        if ((item.modelPatches?.length || 0) >= 100) return send(res, 409, { error: 'Consolidate this model into a new version after 100 patches' });
        try {
          if (b.title !== undefined && (typeof b.title !== 'string' || b.title.length > 500)) throw Error('Invalid title');
          if (b.message !== undefined && (typeof b.message !== 'string' || b.message.length > 6000)) throw Error('Invalid message');
          const bytes = b.data ? decodeData(b.data) : null;
          if (bytes && bytes.length > MAX_PATCH_BYTES) throw Error('Patch exceeds 50 MiB; split it into smaller updates');
          const incoming = bytes ? glbNodes(bytes, true) : new Map();
          if (!incoming.size && !b.removeNodeIds?.length) throw Error('Supply a GLB or nodes to remove');
          const next = applyNodePatch(modelIndex(item), incoming, b.removeNodeIds || []);
          const patch = { id: newId(), revision: (item.modelRevision || 0) + 1, createdAt: new Date().toISOString(), removeNodeIds: b.removeNodeIds || [], bytes: bytes?.length || 0 };
          if (bytes) patch.src = `/files/${storeData(patch.id, 'glb', bytes)}`;
          item.modelPatches = [...(item.modelPatches || []), patch]; item.modelRevision = patch.revision;
          if (b.title !== undefined) item.title = b.title;
          if (b.message !== undefined) item.message = b.message;
          const viewers = viewersOf(item.id);
          const rendered = viewers ? waitRendered(item.id, patch.revision, 60000) : null;
          saveState(); modelIndexes.set(item.id, next); pushItems();
          return send(res, 200, { itemId: item.id, revision: patch.revision, patchId: patch.id, bytes: patch.bytes, rendered: rendered ? await rendered : null, viewers });
        } catch (e) { return send(res, 400, { error: e.message }); }
      }
      if ((m = /^\/api\/items\/([\w-]+)\/marks$/.exec(p)) && req.method === 'POST') {
        const item = state.items.find((i) => i.id === m[1]);
        if (!item) return send(res, 404, { error: 'no such item' });
        const b = await readJson(req);
        item.marks = b.replace ? (b.marks || []) : [...(item.marks || []), ...(b.marks || [])];
        if (b.message) item.message = b.message;
        saveState(); pushItems(b.focus === false ? null : item.id);
        return send(res, 200, { item });
      }
      if ((m = /^\/api\/items\/([\w-]+)$/.exec(p)) && req.method === 'DELETE') {
        if (!deleteItem(m[1])) return send(res, 404, { error: 'no such item' });
        audit(req, `deleted item ${m[1]}`);
        saveState(); pushItems(); broadcast({ type: 'activity', entries: state.activity });
        return send(res, 200, { ok: true });
      }
      // Pin, archive, restore or delete one item or many, or tidy by age.
      // { action, ids?: [...], olderThanDays?: n }
      if (req.method === 'POST' && p === '/api/items/manage') {
        const b = await readJson(req);
        try { const ids = manageItems(b); if (b.action === 'delete' && ids.length) audit(req, `deleted ${ids.length} item(s): ${ids.join(' ')}`); return send(res, 200, { action: b.action, ids }); }
        catch (e) { return send(res, e.status || 400, { error: e.message }); }
      }

      const riffRoute = /^\/api\/items\/([a-z0-9]+)\/riff(\/interrupt)?$/.exec(p);
      if (riffRoute) {
        const item = state.items.find((i) => i.id === riffRoute[1]);
        if (!item) return send(res, 404, { error: 'no such item' });
        const view = () => { const r = item.riffAgent; return r ? { provider: r.provider, model: r.model, effort: r.effort || null, permissionMode: r.permissionMode, cwd: r.cwd, status: r.status, turns: r.turns || 0, lastTurnMs: r.lastTurnMs || null, error: r.error || null, startedAt: r.startedAt } : null; };
        if (riffRoute[2]) { if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' }); return send(res, 200, { interrupted: riff.interrupt(item) }); }
        if (req.method === 'GET') return send(res, 200, { riffAgent: view() });
        if (req.method === 'PUT') {
          try { riff.start(item, await readJson(req)); return send(res, 200, { riffAgent: view() }); }
          catch (e) { return send(res, 400, { error: e.message }); }
        }
        if (req.method === 'DELETE') { riff.stop(item); return send(res, 200, { riffAgent: null }); }
        return send(res, 405, { error: 'method not allowed' });
      }
      const agentRoute = /^\/api\/items\/([a-z0-9]+)\/agent$/.exec(p);
      if (agentRoute) {
        const item = state.items.find(i => i.id === agentRoute[1]);
        if (!item) return send(res, 404, { error:'no such item' });
        if (req.method === 'GET') return send(res, 200, { connection:item.agentConnection || null, feedback:state.feedback.filter(f => f.itemId === item.id).map(f => ({ id:f.id, consumed:f.consumed, delivery:f.delivery || null })) });
        if (req.method === 'PUT') {
          const b = await readJson(req);
          if (!validThreadId(b.threadId)) return send(res, 400, { error:'valid Codex thread UUID required' });
          if (item.agentConnection && item.agentConnection.threadId !== b.threadId) return send(res, 409, { error:'Disconnect the existing chat before changing it.' });
          return send(res, 200, { connection:delivery.bind(item, b.threadId) });
        }
        if (req.method === 'DELETE') { delivery.disconnect(item); return send(res, 200, { connection:null }); }
        return send(res, 405, { error:'method not allowed' });
      }
      if (req.method === 'GET' && p === '/api/feedback/watch') {
        const after = url.searchParams.get('after') || new Date().toISOString();
        const wait = Math.min(Number(url.searchParams.get('wait') || 0), 240);
        if (!unreadSince(after).length && wait > 0) {
          await new Promise((resolve) => {
            const w = { resolve }; w.timer = setTimeout(() => { watchers.delete(w); resolve(); }, wait * 1000);
            watchers.add(w); res.on('close', () => { if (watchers.delete(w)) { clearTimeout(w.timer); resolve(); } });
          });
        }
        if (res.destroyed) return;
        return send(res, 200, { feedback: unreadSince(after), now: new Date().toISOString() });
      }
      const feedbackRoute = /^\/api\/feedback\/([a-z0-9]+)(\/retry)?$/.exec(p);
      if (feedbackRoute) {
        const fb = state.feedback.find(f => f.id === feedbackRoute[1]);
        if (!fb) return send(res, 404, { error:'no such feedback' });
        const item = state.items.find(i => i.id === fb.itemId);
        if (req.method === 'POST' && feedbackRoute[2]) {
          try { delivery.retry(fb,item); return send(res, 200, { delivery:fb.delivery }); }
          catch (e) { return send(res, 409, { error:e.message }); }
        }
        if (req.method === 'GET' && !feedbackRoute[2]) {
          if (fb.consumed) return send(res, 200, { alreadyRead:true, feedback:[], clients:wss.clients.size });
          fb.consumed = true; delivery.read(fb); saveState(); pushItems();
          return send(res, 200, { feedback:[{ ...publicFeedback(fb), imagePath:fb.image ? path.join(FILES_DIR,fb.image) : null, item }], clients:wss.clients.size });
        }
        return send(res, 405, { error:'method not allowed' });
      }

      // iPad sends feedback: composited image + structured data.
      if (req.method === 'POST' && p === '/api/feedback') {
        const b = await readJson(req);
        const item = state.items.find((i) => i.id === b.itemId);
        if (!item) return send(res, 404, { error: 'no such item' });
        const id = newId();
        const fb = { id, itemId: item.id, createdAt: new Date().toISOString(), note: b.note || '', strokes: b.strokes || [], pins: b.pins || [], voice: b.voice || [], camera: b.camera || null, view: b.view || null, consumed: false };
        if (b.image) {
          const ext = /^data:image\/png/.test(b.image) ? 'png' : 'jpg';
          fb.image = storeData(id, ext, decodeData(b.image));
        }
        state.feedback.push(fb);
        saveState();
        if (riff.has(item)) { try { riff.received(fb, item); } catch (e) { fb.delivery = { provider: 'riff', status: 'needs_attention', error: e.message, updatedAt: new Date().toISOString() }; } saveState(); pushItems(); }
        else { wakeWaiters(); wakeWatchers(); delivery.received(fb,item); pushItems(); }
        return send(res, 200, { feedback: publicFeedback(fb) });
      }

      // Agent reads feedback. ?item=ID optional, ?wait=seconds to long-poll.
      if (req.method === 'GET' && p === '/api/feedback') {
        const itemId = url.searchParams.get('item') || null;
        const wait = Math.min(Number(url.searchParams.get('wait') || 0), 3600);
        if (!pendingFeedback(itemId).length && wait > 0) {
          await new Promise((resolve) => {
            const w = { itemId, resolve };
            w.timer = setTimeout(() => { waiters.delete(w); pushWaiting(); resolve(); }, wait * 1000);
            waiters.add(w); pushWaiting();
            res.on('close', () => { if (waiters.delete(w)) { clearTimeout(w.timer); pushWaiting(); resolve(); } });
          });
        }
        if (res.destroyed) return;
        return send(res, 200, { feedback: takeFeedback(itemId), clients: wss.clients.size });
      }
      if (req.method === 'POST' && p === '/api/control') {
        const b = await readJson(req);
        const r = await control(b, Math.min(Number(b.timeoutMs) || 20000, 60000));
        if (r.image) {
          const id = newId(); const name = storeData(id, /^data:image\/png/.test(r.image) ? 'png' : 'jpg', decodeData(r.image));
          r.imagePath = path.join(FILES_DIR, name); delete r.image;
        }
        return send(res, 200, r);
      }
      if (req.method === 'GET' && p === '/api/clients') {
        return send(res, 200, { clients: [...wss.clients].map((c) => ({ visible: c.visible, lastActive: new Date(c.lastActive).toISOString(), ...c.info })) });
      }
      if (req.method === 'POST' && p === '/api/shutdown') {
        send(res, 200, { ok: true });
        setTimeout(() => quit(0), 100);
        return;
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 500, { error: String(e.message || e) });
    }
  }

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') { console.error(`riffpad: port ${cfg.port} is already in use (another hub running? try \`riffpad stop\`, or set RIFFPAD_PORT)`); process.exit(2); }
    throw e;
  });
  if (shapesAvailable()) {
    ensureShapesBundle();
    warmCompression([path.join(SHAPES_DIR, 'ShapesWeb.wasm'), ...fs.readdirSync(LITERT_WASM_DIR).filter((f) => f.endsWith('.wasm')).map((f) => path.join(LITERT_WASM_DIR, f))]);
  }
  server.listen(cfg.port, cfg.host, () => {
    console.log(`riffpad hub on ${cfg.host}:${cfg.port}${secure ? ` and https ${httpsPort}` : ''} (state ${STATE_DIR}, voz ${vozBin ? 'on' : 'off'})`);
    for (const l of links()) console.log(`  ${l.iface}: ${l.http}/?t=${cfg.token}${l.https ? `   ${l.https}/?t=${cfg.token}` : ''}`);
  });
  secure?.on('error', (e) => console.error(`riffpad: HTTPS port ${httpsPort}: ${e.message}`));
  secure?.on('tlsClientError', (e, sock) => console.error(`riffpad: TLS handshake from ${sock.remoteAddress} failed: ${e.code || ''} ${e.message}`));
  secure?.listen(httpsPort, cfg.host);
  advertise(server, cfg, secure && httpsPort);
  return server;
}

// The hub's name on the network, as the iPad app lists it. On a Mac the computer name, because the
// host name changes with the network there.
let computerName = null;
const serviceName = (port) => {
  if (computerName === null) {
    computerName = os.hostname().replace(/\.local$/, '');
    if (process.platform === 'darwin') { try { computerName = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim() || computerName; } catch {} }
  }
  return `RiffPad on ${computerName}${port === 7420 ? '' : ` (${port})`}`;
};
// A fixed id for this hub, so the app finds it again even if its name changes. A hash of the token,
// which reveals nothing about the token.
const hubId = (token) => crypto.createHash('sha256').update('riffpad-hub:' + token).digest('hex').slice(0, 12);

// Bonjour: the native iPad app finds the hub by name, so a changed IP address does not break it.
// The announcement carries no token; the app pairs once with the link or QR code.
function advertise(server, cfg, httpsPort) {
  if (process.env.RIFFPAD_NO_BONJOUR || /^(127\.|::1$|localhost$)/.test(cfg.host)) return;
  let bonjour;
  try {
    bonjour = new Bonjour({}, (e) => console.error(`riffpad: Bonjour: ${e.message}`));
    const svc = bonjour.publish({ name: serviceName(cfg.port), type: 'riffpad', port: cfg.port, txt: { v: '1', id: hubId(cfg.token), web: webVersion(), ...(httpsPort ? { https: String(httpsPort) } : {}) } });
    svc.on?.('error', (e) => console.error(`riffpad: Bonjour: ${e.message}`));
  } catch (e) { console.error(`riffpad: Bonjour: ${e.message}`); return; }
  // Say goodbye on the network when the hub stops, so iPads drop it from their list right away.
  withdraw = (done) => { try { bonjour.unpublishAll(() => { try { bonjour.destroy(); } catch {} done(); }); } catch { done(); } };
  server.on('close', () => withdraw(() => {}));
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => quit(0));
}

// Stop the hub: withdraw the Bonjour announcement first (at most half a second), then exit.
let withdraw = null;
function quit(code) {
  if (!withdraw) process.exit(code);
  const t = setTimeout(() => process.exit(code), 500);
  withdraw(() => { clearTimeout(t); process.exit(code); });
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return { items: s.items || [], feedback: s.feedback || [], activity: Array.isArray(s.activity) ? s.activity.slice(-200) : [] };
  } catch { return { items: [], feedback: [], activity: [] }; }
}
