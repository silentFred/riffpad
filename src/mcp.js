// MCP bridge (stdio). Each agent session runs one of these; they all share one hub.
// If the hub is not running, the bridge starts it as a detached background process.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig, STATE_DIR } from './config.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'riffpad.js');
const cfg = loadConfig();
const BASE = process.env.RIFFPAD_URL || `http://127.0.0.1:${cfg.port}`;

async function api(method, p, body, timeoutMs = 30000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(BASE + p, {
      method, signal: ctl.signal,
      headers: { 'x-riffpad-token': cfg.token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `hub ${r.status}`);
    return j;
  } finally { clearTimeout(t); }
}

async function hubUp() {
  try { const s = await api('GET', '/api/status', null, 1500); return s.ok ? s : null; } catch { return null; }
}

let starting = null;
async function ensureHub() {
  let s = await hubUp();
  if (s) return s;
  // One spawn at a time, even if several tool calls arrive together.
  starting ||= spawnHub().finally(() => { starting = null; });
  return starting;
}

async function spawnHub() {
  let s = await hubUp();
  if (s) return s;
  if (process.env.RIFFPAD_URL) throw new Error(`riffpad hub not reachable at ${BASE}`);
  const log = fs.openSync(path.join(STATE_DIR, 'hub.log'), 'a');
  const child = spawn(process.execPath, [BIN, 'serve'], { detached: true, stdio: ['ignore', log, log], env: process.env });
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 150));
    if ((s = await hubUp())) return s;
  }
  throw new Error(`riffpad hub did not start; see ${path.join(STATE_DIR, 'hub.log')}`);
}

function loadSource({ path: p, url, data_base64, format }) {
  if (p) {
    const abs = path.resolve(p);
    return { data: fs.readFileSync(abs).toString('base64'), format: (format || path.extname(abs).slice(1)).toLowerCase() };
  }
  if (data_base64) {
    if (!format) throw new Error('format is required with data_base64');
    return { data: data_base64, format: format.toLowerCase() };
  }
  if (url) return null; // handled async
  throw new Error('give one of path, url or data_base64');
}
// Compress big GLBs before upload (loaded lazily: most calls never need it).
async function shrink(src) {
  if (src?.format !== 'glb') return src;
  const { compressGlb } = await import('./compress.js');
  const r = await compressGlb(Buffer.from(src.data, 'base64'));
  return r.compressed ? { ...src, data: r.bytes.toString('base64') } : src;
}
async function fetchSource(url, format) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fetch ${url}: ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const ext = format || path.extname(new URL(url).pathname).slice(1) || (r.headers.get('content-type') || '').split('/')[1]?.split(/[;+]/)[0];
  return { data: buf.toString('base64'), format: String(ext || '').toLowerCase().replace('jpeg', 'jpg') };
}

const text = (s) => ({ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 2) });
// One line the agent can trust as the outcome; riffpad is a black box to it.
const renderLine = (r, clients) => {
  if (!clients) return ' Saved on the board. No iPad is connected, so it shows when the user opens riffpad (call riffpad_connect for the link).';
  if (!r) return ' Saved; it is not open on the iPad and loads when the user opens it.';
  if (r.ok) return ` Rendered on the iPad in ${(r.ms / 1000).toFixed(1)} s.`;
  if (r.timedOut) return ' The iPad has not reported rendering yet (it may be asleep or still loading). It is saved and will show when ready; do not resend.';
  return ` The iPad failed to render it: ${r.error}.`;
};
const noClientsHint = (clients) => clients ? '' : '\nNo iPad is connected right now. Call riffpad_connect to get the link/QR for the user.';

// ---------- shapes for agent marks ----------
const pt2 = z.tuple([z.number(), z.number()]);
const pt3 = z.tuple([z.number(), z.number(), z.number()]);
const mark = z.object({
  type: z.enum(['arrow', 'circle', 'rect', 'text', 'path', 'pin', 'line3d']).describe('Shape type'),
  from: pt2.optional().describe('arrow start, normalized [x,y] (0..1 of image width/height, origin top-left)'),
  to: pt2.optional().describe('arrow end, normalized'),
  center: pt2.optional().describe('circle center, normalized'),
  radius: z.number().optional().describe('circle radius as a fraction of image width'),
  x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(),
  at: pt2.optional().describe('text or 2D pin position, normalized'),
  position: pt3.optional().describe('3D pin position in model units (for model items)'),
  points: z.array(z.array(z.number())).optional().describe('path: normalized [x,y] points; line3d: [x,y,z] model-space points'),
  text: z.string().optional().describe('text for text marks'),
  label: z.string().optional().describe('label shown next to arrow/circle/rect/pin'),
  color: z.string().optional().describe('CSS colour, default agent blue'),
  width: z.number().optional().describe('stroke width in screen px, default 3'),
}).describe('A mark drawn by the agent on top of an item');

const INSTRUCTIONS = `riffpad is a shared visual whiteboard between you and the user on their iPad (Apple Pencil).
Loop: put something on the board (riffpad_show_image / riffpad_show_model / riffpad_blank_canvas), optionally draw on it yourself (riffpad_annotate), then call riffpad_wait_for_feedback. The user draws and writes on the iPad and taps Send; you receive the annotated image plus structured strokes, pins and their note. Iterate.
When the user wants automatic feedback, connect each review item to this conversation with riffpad_agent_connection (explicit Codex thread UUID). Each Send enters the chat queue and is read with riffpad_read_feedback; do not keep a consuming waiter in the background. Queue acceptance and actual agent read are separate receipts.
riffpad is a black box: do not read its source, test it or check that it rendered. Show and update results say whether the iPad rendered the item; that is the confirmation.
While working, use riffpad_agent_update for concise public progress (actions, findings, checks). This streams to the iPad activity transcript without stealing its view.
For 3D items the user's strokes and pins are projected onto the model surface, so feedback includes model-space coordinates.
The user can also start threads from the iPad (a sketch or a photo); those arrive through riffpad_wait_for_feedback without an item_id filter.
If no iPad is connected, call riffpad_connect and show the user the link or QR.`;

// Push Sends to Claude Code as channel events. Non-consuming: the Send stays unread
// until the agent calls riffpad_read_feedback, so a dropped event loses nothing.
async function pushLoop(server, listening) {
  const isClaude = () => /claude/i.test(server.server.getClientVersion()?.name || '');
  let after = new Date().toISOString();
  const sent = new Set();
  for (;;) {
    try {
      if (!listening.size || !isClaude()) { await new Promise((r) => setTimeout(r, 2000)); continue; }
      const r = await api('GET', `/api/feedback/watch?after=${encodeURIComponent(after)}&wait=240`, null, 255000);
      // Give a blocking riffpad_wait_for_feedback in this session a moment to take it first.
      const fresh = r.feedback.filter((f) => listening.has(f.itemId) && !f.codex && !sent.has(f.id));
      if (fresh.length) {
        await new Promise((res) => setTimeout(res, 1200));
        const still = new Set((await api('GET', `/api/feedback/watch?after=${encodeURIComponent(after)}`)).feedback.map((f) => f.id));
        for (const f of fresh) {
          sent.add(f.id);
          if (!still.has(f.id)) continue;
          await server.server.notification({ method: 'notifications/claude/channel', params: {
            content: `The user tapped Send on riffpad item "${f.title || f.itemId}". Call riffpad_read_feedback with feedback_id "${f.id}", then act on it (post a one-line plan with riffpad_agent_update first).${f.note ? `\nTheir note: ${f.note}` : ''}`,
            meta: { feedback_id: f.id, item_id: f.itemId, kind: f.kind || 'item' } } });
        }
      }
      for (const f of r.feedback) if (f.createdAt > after) after = f.createdAt;
    } catch { await new Promise((r) => setTimeout(r, 3000)); }
  }
}

const CHANNEL_INSTRUCTIONS = `
In Claude Code with riffpad loaded as a channel, a Send on an item you showed arrives by itself as <channel source="riffpad" feedback_id="..." item_id="...">. When one arrives, call riffpad_read_feedback with that feedback_id and act on it; do not keep riffpad_wait_for_feedback running. If no channel event arrives, wait or check as usual.`;

export async function startMcp() {
  // 'claude/channel' lets this server push a Send into an open Claude Code session
  // (research preview: the session must load riffpad as a channel). Other clients ignore it.
  const server = new McpServer({ name: 'riffpad', version: '0.1.0' }, { instructions: INSTRUCTIONS + CHANNEL_INSTRUCTIONS, capabilities: { experimental: { 'claude/channel': {} } } });
  const listening = new Set();   // items this session showed or asked to follow

  server.registerTool('riffpad_agent_connection', {
    title: 'Connect feedback to a Codex chat',
    description: 'Configure durable automatic delivery for ONE board item. When the user requests automatic agent feedback, connect the current Codex thread UUID explicitly. Each Send is queued to that same chat; feedback stays unread until fetched. Queue acceptance is not proof of waking an idle desktop chat. Status exposes receipts/errors. Disconnect pauses future delivery; messages already in Codex remain queued. Retry is for failed/uncertain delivery only; check the chat queue first for uncertain attempts.',
    inputSchema: { item_id:z.string(), action:z.enum(['status','connect','disconnect','retry']).default('status'), thread_id:z.string().optional(), feedback_id:z.string().optional() },
  }, async a => {
    await ensureHub(); const route = `/api/items/${encodeURIComponent(a.item_id)}/agent`;
    if (a.action === 'connect') {
      if (!a.thread_id) throw Error('Pass the current Codex thread UUID explicitly.');
      return { content:[text(await api('PUT',route,{threadId:a.thread_id}))] };
    }
    if (a.action === 'disconnect') return { content:[text(await api('DELETE',route))] };
    if (a.action === 'retry') {
      if (!a.feedback_id) throw Error('feedback_id required');
      const status = await api('GET',route);
      if (!status.feedback.some(f => f.id === a.feedback_id)) throw Error('Feedback does not belong to this item');
      return { content:[text(await api('POST',`/api/feedback/${encodeURIComponent(a.feedback_id)}/retry`,{}))] };
    }
    return { content:[text(await api('GET',route))] };
  });

  server.registerTool('riffpad_agent_update', {
    title: 'Show live agent progress',
    description: 'Post a public progress message to the iPad’s live Agent activity transcript. Does not change the open item, camera, draft or feedback queue. Send concise actions, findings and results; never hidden reasoning or secrets. This is an explicit update, not automatic access to the host chat. Reuse update_id with the same agent and item to replace a streaming/status message.',
    inputSchema: {
      message: z.string().trim().min(1).max(6000),
      agent: z.string().trim().min(1).max(80).optional().describe('Display name, e.g. House design'),
      status: z.enum(['working', 'waiting', 'done', 'error']).optional(),
      item_id: z.string().optional().describe('Related board item; omit for board-wide progress'),
      update_id: z.string().trim().min(1).max(80).optional().describe('Stable ID for replacing this update; omit to append a transcript entry'),
    },
  }, async (a) => {
    await ensureHub();
    const { entry } = await api('POST', '/api/activity', { message: a.message, agent: a.agent, status: a.status, itemId: a.item_id, updateId: a.update_id });
    return { content: [text(`Agent update ${entry.id} shown (${entry.status}).`)] };
  });

  server.registerTool('riffpad_connect', {
    title: 'Connect the iPad',
    description: 'Start the riffpad hub if needed and return the URL(s) and a QR code the user opens on their iPad. Also reports whether an iPad is connected.',
    inputSchema: {},
  }, async () => {
    const s = await ensureHub();
    const urls = (s.links || s.urls.map((u) => ({ iface: u.iface, http: u.url }))).map((l) => ({ iface: l.iface, url: `${l.https || l.http}/?t=${cfg.token}`, http: `${l.http}/?t=${cfg.token}`, https: l.https }));
    const caNote = urls[0]?.https ? `\nHTTPS is needed for the microphone (voice notes). Install the CA once on the iPad: open ${urls[0].http.split('/?')[0]}/ca.crt, then Settings > Profile Downloaded > Install, then Settings > General > About > Certificate Trust Settings > enable "riffpad local CA".` : '';
    // A one-time code for the riffpad iPad app, in case the user has it.
    const pairCode = await api('POST', '/api/pair/start').catch(() => null);
    const appNote = pairCode ? `\nUsing the riffpad iPad app instead of Safari? In the app, pick "${pairCode.name}" and enter the code ${pairCode.code.slice(0, 3)} ${pairCode.code.slice(3)} (works once, expires in ${Math.round(pairCode.ttlSec / 60)} minutes).` : '';
    const content = [text(`Connected iPads: ${s.clients}. Voice transcription: ${s.voz ? `on (Desert Ant voz, ${s.voice === 'browser' ? 'on the iPad' : 'on this computer'})` : 'off (see riffpad doctor)'}\nOpen on the iPad (same network or Tailscale), then Share > Add to Home Screen for full screen:\n${urls.map((u) => `  ${u.iface}: ${u.url}${u.https ? `\n    (plain HTTP, no mic: ${u.http})` : ''}`).join('\n')}${caNote}${appNote}`)];
    if (urls[0]) {
      const png = await QRCode.toDataURL(urls[0].url, { margin: 1, width: 360 });
      content.push({ type: 'image', data: png.split(',')[1], mimeType: 'image/png' });
    }
    return { content };
  });

  server.registerTool('riffpad_show_image', {
    title: 'Show an image on the iPad',
    description: 'Push an image (png, jpg, webp, gif, svg) to the iPad for the user to draw on. Give exactly one of path, url or data_base64. Returns the item_id. Follow with riffpad_wait_for_feedback.',
    inputSchema: {
      path: z.string().optional().describe('Local file path'),
      url: z.string().optional().describe('http(s) URL to fetch'),
      data_base64: z.string().optional().describe('Raw base64 bytes (needs format)'),
      format: z.string().optional().describe('png, jpg, webp, gif or svg (inferred from path/url)'),
      title: z.string().optional().describe('Short title shown on the iPad'),
      message: z.string().optional().describe('What you want from the user, shown above the image'),
      marks: z.array(mark).optional().describe('Optional marks to draw on top straight away'),
    },
  }, async (a) => {
    const s = await ensureHub();
    const src = loadSource(a) || await fetchSource(a.url, a.format);
    const { item, rendered, clients } = await api('POST', '/api/items', { riffSession: process.env.RIFFPAD_RIFF_SESSION, kind: 'image', ...src, title: a.title, message: a.message, marks: a.marks }, 120000);
    listening.add(item.id);
    return { content: [text(`Item ${item.id}.${renderLine(rendered, clients)}`)], isError: rendered?.ok === false };
  });

  server.registerTool('riffpad_show_model', {
    title: 'Show a 3D model on the iPad',
    description: 'Push a 3D model (glb, stl, obj, ply; gltf only if self-contained) to the iPad. The user orbits with fingers and draws on the surface with the Pencil. Returns the item_id.',
    inputSchema: {
      path: z.string().optional().describe('Local file path'),
      url: z.string().optional(),
      data_base64: z.string().optional(),
      format: z.string().optional().describe('glb, gltf, stl, obj or ply'),
      up_axis: z.enum(['y', 'z']).optional().describe('Model up axis. Default: y for glb/gltf/obj, z for stl/ply (Blender/CAD exports)'),
      title: z.string().optional(),
      message: z.string().optional(),
      marks: z.array(mark).optional().describe('Optional 3D pins (type pin with position) or line3d marks'),
    },
  }, async (a) => {
    const s = await ensureHub();
    const src = await shrink(loadSource(a) || await fetchSource(a.url, a.format));
    const upAxis = a.up_axis || (['stl', 'ply'].includes(src.format) ? 'z' : 'y');
    const { item, rendered, clients } = await api('POST', '/api/items', { riffSession: process.env.RIFFPAD_RIFF_SESSION, kind: 'model', ...src, upAxis, title: a.title, message: a.message, marks: a.marks }, 300000);
    listening.add(item.id);
    return { content: [text(`3D item ${item.id}.${renderLine(rendered, clients)}`)], isError: rendered?.ok === false };
  });

  server.registerTool('riffpad_get_model_nodes', {
    title: 'Inspect model update IDs',
    description: 'List stable GLB node IDs and the current model revision for incremental updates. Filter names/IDs with query. Requires node.extras.riffpadNodeId in the base GLB.',
    inputSchema: { item_id: z.string(), query: z.string().optional(), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(1000).optional() },
  }, async a => {
    await ensureHub(); const q = new URLSearchParams();
    for (const k of ['query', 'offset', 'limit']) if (a[k] !== undefined) q.set(k, a[k]);
    return { content: [text(await api('GET', `/api/items/${a.item_id}/model-nodes?${q}`))] };
  });

  server.registerTool('riffpad_update_model', {
    title: 'Update changed model parts',
    description: 'Apply a small self-contained GLB to an existing model without moving the camera or clearing drafts. Remove/replacement targets use stable node IDs from riffpad_get_model_nodes. Each incoming GLB scene root needs extras.riffpadNodeId and ORIGINAL MODEL-SPACE transforms (not the removed parent’s local frame). Remove old IDs explicitly before reusing them. Expected revision prevents stale overwrites. Max 50 MiB per patch; replay persists on reconnect. Omit path for removal-only edits. The result says whether the iPad rendered it; no need to check.',
    inputSchema: { item_id: z.string(), expected_revision: z.number().int().min(0), path: z.string().optional(), remove_node_ids: z.array(z.string()).default([]), title: z.string().max(500).optional(), message: z.string().max(6000).optional() },
  }, async a => {
    await ensureHub(); const src = a.path ? await shrink(loadSource({ path: a.path })) : null;
    if (src && src.format !== 'glb') throw Error('Patches must be GLB files');
    const result = await api('POST', `/api/items/${a.item_id}/model-patches`, { data: src?.data, removeNodeIds: a.remove_node_ids, expectedRevision: a.expected_revision, title: a.title, message: a.message }, 120000);
    const r = result.rendered;
    const line = `Model ${result.itemId} is at revision ${result.revision} (${(result.bytes / 1e6).toFixed(2)} MB patch).${result.viewers ? renderLine(r, 1) : ' It is not open on the iPad; it applies when opened.'}`;
    return { content: [text(line)], isError: r?.ok === false };
  });

  server.registerTool('riffpad_blank_canvas', {
    title: 'Ask the user to sketch',
    description: 'Put a blank canvas on the iPad and ask the user to sketch something. Returns the item_id.',
    inputSchema: {
      title: z.string().optional(),
      message: z.string().optional().describe('What you want them to sketch'),
      background: z.string().optional().describe('CSS colour, default white'),
      width: z.number().optional(), height: z.number().optional(),
      marks: z.array(mark).optional().describe('Optional starting marks, e.g. a rough layout to sketch over'),
    },
  }, async (a) => {
    const s = await ensureHub();
    const { item, rendered, clients } = await api('POST', '/api/items', { riffSession: process.env.RIFFPAD_RIFF_SESSION, kind: 'blank', title: a.title, message: a.message, background: a.background, width: a.width, height: a.height, marks: a.marks }, 60000);
    listening.add(item.id);
    return { content: [text(`Blank canvas ${item.id}.${renderLine(rendered, clients)}`)] };
  });

  server.registerTool('riffpad_annotate', {
    title: 'Draw on an item',
    description: 'Draw your own marks (arrows, circles, boxes, text, paths, pins; 3D pins and lines on models) on an existing item, for example to answer the user or point at something. 2D coordinates are normalized 0..1 with origin top-left.',
    inputSchema: {
      item_id: z.string(),
      marks: z.array(mark),
      replace: z.boolean().optional().describe('Replace your previous marks instead of adding'),
      message: z.string().optional().describe('Replace the message shown above the item'),
    },
  }, async (a) => {
    await ensureHub();
    await api('POST', `/api/items/${a.item_id}/marks`, { marks: a.marks, replace: a.replace, message: a.message });
    return { content: [text(`Drew ${a.marks.length} mark(s) on ${a.item_id}.`)] };
  });

  // Keep tool results small: at most 48 points per stroke, evenly spaced, ends kept.
  const thin = (pts, max = 48) => {
    if (!pts?.length) return undefined;
    if (pts.length <= max) return pts;
    const out = []; for (let i = 0; i < max; i++) out.push(pts[Math.round((i * (pts.length - 1)) / (max - 1))]);
    return out;
  };
  // Merge what was said and what was drawn into one ordered list, in seconds
  // from the first event, so the agent can match "this" to the stroke drawn then.
  const timeline = (f) => {
    const ev = [];
    (f.voice || []).forEach((v) => { if (!v.startedAt) return; for (const [a, b, t] of v.sentences || []) ev.push({ t: v.startedAt + a * 1000, end: v.startedAt + b * 1000, say: t }); });
    (f.strokes || []).forEach((s, i) => { if (s.t0) ev.push({ t: s.t0, end: s.t1, stroke: i + 1 }); });
    (f.pins || []).forEach((p) => { if (p.t) ev.push({ t: p.t, pin: p.n, label: p.label || undefined }); });
    if (!ev.length || !ev.some((e) => e.say)) return undefined;
    ev.sort((a, b) => a.t - b.t);
    const t0 = ev[0].t, r = (v) => Math.round((v - t0) / 100) / 10;
    return ev.map(({ t, end, ...e }) => ({ at: r(t), ...(end ? { to: r(end) } : {}), ...e }));
  };
  const feedbackContent = (list, clients) => {
    if (!list.length) return [text(`No feedback yet.${noClientsHint(clients)}`)];
    const out = [];
    for (const f of list) {
      const it = f.item || {};
      const summary = {
        feedback_id: f.id, item_id: f.itemId, item_title: it.title, item_kind: it.kind, item_from: it.from,
        note: f.note, image_path: f.imagePath,
        strokes: (f.strokes || []).map((s, i) => ({ n: i + 1, color: s.color, tool: s.tool, ...(s.shape ? { shape: s.shape } : {}), bbox: s.bbox, bbox3d: s.bbox3d, onSurface: s.onSurface, points: thin(s.points), points3d: thin(s.points3d) })),
        voice: (f.voice || []).map((v) => ({ text: v.text, durationSec: v.durationSec, audio_path: v.audioPath, words: v.words })),
        timeline: timeline(f),
        pins: f.pins, camera: f.camera, view: f.view, at: f.createdAt,
      };
      out.push(text(summary));
      if (f.imagePath && fs.existsSync(f.imagePath)) {
        const mime = f.imagePath.endsWith('.png') ? 'image/png' : 'image/jpeg';
        out.push({ type: 'image', data: fs.readFileSync(f.imagePath).toString('base64'), mimeType: mime });
      }
    }
    return out;
  };

  server.registerTool('riffpad_read_feedback', {
    title: 'Read a delivered feedback send',
    description: 'Read one exact feedback ID from an automatic delivery message, returning its annotated image, note, camera and structured marks. Marks it read. Already-read IDs return a receipt instead of re-triggering edits. Does not consume any other item/session feedback.',
    inputSchema: { feedback_id:z.string() },
  }, async a => {
    await ensureHub(); const r = await api('GET',`/api/feedback/${encodeURIComponent(a.feedback_id)}`);
    return { content:r.alreadyRead ? [text(`Feedback ${a.feedback_id} was already read. Check the conversation for its ongoing or completed work; do not repeat edits.`)] : feedbackContent(r.feedback,r.clients) };
  });

  server.registerTool('riffpad_wait_for_feedback', {
    title: 'Wait for the user',
    description: 'Block until the user taps Send on the iPad, then return their annotated image, note, strokes (2D bbox in normalized coords; 3D points on models) and pins. Without item_id it returns feedback on any item, including threads the user started.',
    inputSchema: {
      item_id: z.string().optional(),
      timeout_seconds: z.number().optional().describe('Default 600, max 3600'),
    },
  }, async (a) => {
    await ensureHub();
    // Long-poll in rounds: Node's fetch gives up when a response takes more
    // than 5 minutes to start, so never ask the hub to hold a request longer.
    const until = Date.now() + Math.min(a.timeout_seconds ?? 600, 3600) * 1000;
    let r;
    do {
      const wait = Math.max(1, Math.min(240, Math.round((until - Date.now()) / 1000)));
      const q = new URLSearchParams({ wait: String(wait) });
      if (a.item_id) q.set('item', a.item_id);
      r = await api('GET', `/api/feedback?${q}`, null, (wait + 15) * 1000);
    } while (!r.feedback.length && Date.now() < until - 1000);
    return { content: feedbackContent(r.feedback, r.clients) };
  });

  server.registerTool('riffpad_get_feedback', {
    title: 'Check for feedback',
    description: 'Return unread feedback without waiting.',
    inputSchema: { item_id: z.string().optional() },
  }, async (a) => {
    await ensureHub();
    const q = new URLSearchParams(a.item_id ? { item: a.item_id } : {});
    const r = await api('GET', `/api/feedback?${q}`);
    return { content: feedbackContent(r.feedback, r.clients) };
  });

  // ---------- remote control of the live tablet ----------
  const controlResult = (r, what) => {
    if (!r.ok) return { content: [text(`${what} failed: ${r.error}`)], isError: true };
    const out = [text({ ok: true, ...(r.state ? { state: r.state } : {}), image_path: r.imagePath })];
    if (r.imagePath && fs.existsSync(r.imagePath)) out.push({ type: 'image', data: fs.readFileSync(r.imagePath).toString('base64'), mimeType: r.imagePath.endsWith('.png') ? 'image/png' : 'image/jpeg' });
    return { content: out };
  };
  const control = async (cmd) => { await ensureHub(); return api('POST', '/api/control', { timeoutMs: 30000, ...cmd }, 40000); };

  server.registerTool('riffpad_ipad_snapshot', {
    title: 'See the tablet',
    description: 'Capture what the tablet shows right now: the current item at its current pan/zoom or 3D camera, including the user\'s unsent marks, plus UI state (open item, tool, colour, sidebar, viewport, dark mode, unsent note, draft counts, 3D camera).',
    inputSchema: {},
  }, async () => controlResult(await control({ action: 'snapshot' }), 'Snapshot'));

  server.registerTool('riffpad_ipad_control', {
    title: 'Drive the tablet',
    description: 'Control the live tablet view, then return a snapshot. Actions: open (item_id), view (2D: zoom relative to fit, center [x,y] normalized; 3D: preset front|back|left|right|top|bottom|iso|fit, yaw/pitch degrees to orbit, zoom >1 closer, position/target in model coordinates), fit, ui (sidebar, show_agent_marks, finger_draw, tool pen|marker|pin|eraser, color, width, callout expanded, wireframe), toast (text, a short notice on screen), reload. Use it to show the user something specific, for example orbit the model to the part you changed.',
    inputSchema: {
      action: z.enum(['open', 'view', 'fit', 'ui', 'toast', 'reload']),
      item_id: z.string().optional(),
      preset: z.enum(['front', 'back', 'left', 'right', 'top', 'bottom', 'iso', 'fit']).optional(),
      yaw: z.number().optional().describe('3D: degrees to orbit left/right'),
      pitch: z.number().optional().describe('3D: degrees to orbit up/down'),
      zoom: z.number().optional().describe('2D: scale relative to fit. 3D: factor, >1 moves closer'),
      center: pt2.optional().describe('2D: normalized point to center on'),
      position: pt3.optional().describe('3D: camera position, model coordinates'),
      target: pt3.optional().describe('3D: look-at point, model coordinates'),
      sidebar: z.boolean().optional(), show_agent_marks: z.boolean().optional(), finger_draw: z.boolean().optional(),
      tool: z.enum(['pen', 'marker', 'pin', 'eraser']).optional(), color: z.string().optional(), width: z.number().optional(),
      wireframe: z.boolean().optional().describe('3D: show the model as wireframe (true) or shaded (false)'),
      fov: z.number().min(15).max(110).optional().describe('3D: field of view in degrees (default 40; wide for rooms, narrow for details)'),
      callout: z.boolean().optional().describe('true expands the agent message, false collapses it'),
      text: z.string().optional().describe('toast text'),
      snapshot: z.boolean().optional().describe('Return a snapshot afterwards (default true)'),
    },
  }, async (a) => {
    const cmd = { action: a.action, itemId: a.item_id, preset: a.preset, yaw: a.yaw, pitch: a.pitch, zoom: a.zoom, center: a.center, position: a.position, target: a.target,
      sidebar: a.sidebar, showAgent: a.show_agent_marks, fingerDraw: a.finger_draw, tool: a.tool, color: a.color, width: a.width, callout: a.callout, wireframe: a.wireframe, fov: a.fov, text: a.text, snapshot: a.snapshot };
    return controlResult(await control(cmd), a.action);
  });

  server.registerTool('riffpad_list_items', {
    title: 'List board items',
    description: 'List items on the board with their feedback counts. Archived items are left out unless include_archived is true.',
    inputSchema: { include_archived: z.boolean().optional() },
  }, async (a) => {
    await ensureHub();
    const { items } = await api('GET', '/api/items');
    return { content: [text(items.filter((i) => a.include_archived || !i.archivedAt).map((i) => ({ id: i.id, kind: i.kind, from: i.from, title: i.title, created: i.createdAt,
      ...(i.pinned ? { pinned: true } : {}), ...(i.archivedAt ? { archived: i.archivedAt } : {}),
      feedback: i.feedback.length, unread: i.feedback.filter((f) => !f.consumed).length })))] };
  });

  server.registerTool('riffpad_manage_items', {
    title: 'Tidy the board',
    description: 'Pin, unpin, archive, restore or delete board items, so the board does not pile up. Give item_ids, or older_than_days to tidy by age: archive takes active items untouched that long, delete takes archived items untouched that long. Age-based tidying skips pinned items, items with unread feedback and items an agent waits on. Archive is reversible; delete removes the item, its feedback and its files for good, so delete only what the user asked to remove or what is already archived. The hub also archives items untouched for 7 days on its own (RIFFPAD_AUTO_ARCHIVE_DAYS, 0 = off).',
    inputSchema: {
      action: z.enum(['archive', 'restore', 'pin', 'unpin', 'delete']),
      item_ids: z.array(z.string()).optional(),
      older_than_days: z.number().min(0).optional(),
    },
  }, async (a) => {
    await ensureHub();
    try {
      const r = await api('POST', '/api/items/manage', { action: a.action, ids: a.item_ids, olderThanDays: a.older_than_days });
      return { content: [text({ action: r.action, changed: r.ids.length, ids: r.ids })] };
    } catch (e) { return { content: [text(`Manage items failed: ${e.message}`)], isError: true }; }
  });

  server.registerTool('riffpad_riff_agent', {
    title: 'Dedicated riff agent',
    description: 'Give ONE board item its own small, fast agent, so the user gets a reply in seconds to a minute instead of waiting for this chat. The hub runs a dedicated Claude Code session for the item: each Send goes straight to it, it reads the marks, edits files in cwd, pushes the next version, and streams its progress to the iPad. Use it when the user wants quick back-and-forth on an item whose changes are small and local (colours, sizes, moving or reshaping a part). Write a brief that lets a fresh agent work alone: what the item is, the exact files and commands that produce it, how to export and push an update (tool names, node IDs, paths), units and coordinate conventions, and what it must not touch. Actions: start (cwd + brief required), status, interrupt (stop the current turn), stop (remove the agent). New versions it shows keep the same agent. While it is active, do not wait for feedback on that item yourself.',
    inputSchema: {
      item_id: z.string(), action: z.enum(['start', 'status', 'interrupt', 'stop']).default('status'),
      cwd: z.string().optional().describe('Absolute project folder the riff agent works in'),
      brief: z.string().optional().describe('20-8000 characters; see the tool description'),
      model: z.string().optional().describe('Claude model alias or name. Default sonnet (fast). Use opus for harder edits.'),
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Reasoning effort. Lower is faster. Default: the model default.'),
      permission_mode: z.enum(['auto', 'acceptEdits', 'plan']).optional().describe('Default auto: edits and commands run under Claude Code auto-mode safety checks.'),
    },
  }, async (a) => {
    await ensureHub(); const route = `/api/items/${encodeURIComponent(a.item_id)}/riff`;
    try {
      if (a.action === 'start') return { content: [text(await api('PUT', route, { cwd: a.cwd, brief: a.brief, model: a.model, effort: a.effort, permissionMode: a.permission_mode }))] };
      if (a.action === 'stop') return { content: [text(await api('DELETE', route))] };
      if (a.action === 'interrupt') return { content: [text(await api('POST', route + '/interrupt', {}))] };
      return { content: [text(await api('GET', route))] };
    } catch (e) { return { content: [text(`Riff agent ${a.action} failed: ${e.message}`)], isError: true }; }
  });

  server.registerTool('riffpad_follow', {
    title: 'Follow an item',
    description: 'Claude Code channel push only: follow (or stop following) an item this session did not show itself, so its Sends arrive as channel events. Items you show are followed automatically. Has no effect in clients without channels.',
    inputSchema: { item_id: z.string(), follow: z.boolean().default(true) },
  }, async (a) => {
    a.follow ? listening.add(a.item_id) : listening.delete(a.item_id);
    return { content: [text(`${a.follow ? 'Following' : 'Stopped following'} ${a.item_id}. Following: ${[...listening].join(', ') || 'nothing'}.`)] };
  });

  await server.connect(new StdioServerTransport());
  pushLoop(server, listening).catch(() => {});
  // Exit when the client goes away. Otherwise an in-flight long-poll keeps
  // running for up to an hour and consumes feedback meant for another session.
  const bye = () => process.exit(0);
  process.stdin.on('end', bye);
  process.stdin.on('close', bye);
  ensureHub().catch((e) => console.error(String(e)));
}
