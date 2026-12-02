import { deliveryReceipt } from './delivery.js';
// RiffPad iPad app: board list, stage switching, tools, undo, send.
import { Stage2D } from './stage2d.js';
import { NativeStage2D, nativeStage2D } from './stage2d-native.js';
import { createAgentPanel } from './agent-panel.js';
import { COLORS } from './draw.js';
import { loadShapes, onShapesState, shapesState } from './snap.js';
import { setDesertAntKey } from './desertant.js';

const $ = (s) => document.querySelector(s);
const ui = {
  wireframe: (() => { try { return localStorage.getItem('riffpad.wireframe') === '1'; } catch { return false; } })(),
  fov: (() => { try { const v = Number(localStorage.getItem('riffpad.fov')); return v >= 15 && v <= 110 ? v : 40; } catch { return 40; } })(),
  tool: 'pen', color: COLORS[0], width: 4, fingerDraw: !matchMedia('(pointer: coarse)').matches, showAgent: true, penSeen: false,
};
let items = [];
let currentId = null;
let stage = null;
let waiting = [];
let activity = [];
const agentPanel = createAgentPanel(() => ({ item: items.find(i => i.id === currentId), activity, waiting }));
const drafts = new Map(); // itemId -> { strokes, pins, undo, redo, note }
let Stage3D = null;       // lazy, so 2D works even if WebGL code fails to load

// ---------- persistence of the user's in-progress marks ----------
const DKEY = 'riffpad.drafts.v1';
try { for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(DKEY) || '{}'))) drafts.set(k, { voice: [], ...v, undo: [], redo: [] }); } catch {}
let saveT = 0;
function writeDrafts() {
  clearTimeout(saveT); saveT = 0;
  try {
    const o = {};
    for (const [k, d] of drafts) {
      const voice = (d.voice || []).filter((c) => !c.pending);
      if (d.strokes.length || d.pins.length || d.note || voice.length) o[k] = { strokes: d.strokes, pins: d.pins, note: d.note, voice };
    }
    localStorage.setItem(DKEY, JSON.stringify(o));
  } catch {}
}
function saveDrafts() { clearTimeout(saveT); saveT = setTimeout(writeDrafts, 400); }
// A reload (the agent can ask for one) or closing the page must not lose the last 400 ms of work.
addEventListener('pagehide', () => { if (saveT) writeDrafts(); });
const draftOf = (id) => { if (!drafts.has(id)) drafts.set(id, { strokes: [], pins: [], voice: [], undo: [], redo: [], note: '' }); return drafts.get(id); };

// ---------- socket ----------
let ws, wsRetry = 500, webVersion = null;
const deviceInfo = () => ({
  viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, dark: matchMedia('(prefers-color-scheme: dark)').matches,
  standalone: !!(navigator.standalone || matchMedia('(display-mode: standalone)').matches),
  touch: navigator.maxTouchPoints, platform: navigator.platform, shell: window.webkit?.messageHandlers?.riffpadNative ? 'ios' : 'web',
});
const wsSend = (o) => { if (ws?.readyState === 1) ws.send(JSON.stringify(o)); };
document.addEventListener('visibilitychange', () => wsSend({ type: 'active', visible: !document.hidden }));
let lastPing = 0;
addEventListener('pointerdown', () => { if (Date.now() - lastPing > 5000) { lastPing = Date.now(); wsSend({ type: 'active', visible: true }); } }, true);
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { $('#conn').classList.add('on'); $('#conn-text').textContent = 'Connected'; wsRetry = 500; };
  ws.onclose = () => { $('#conn').classList.remove('on'); $('#conn-text').textContent = 'Offline, reconnecting…'; setTimeout(connect, wsRetry = Math.min(wsRetry * 2, 8000)); };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === 'hello') {
      // Reload when the web app on the hub is newer than the one running here.
      if (webVersion && m.version !== webVersion) { location.reload(); return; }
      webVersion = m.version; voiceSide = m.voice || null; setDesertAntKey(m.dalApiKey);
      if (native || (voiceSide && voiceSide !== 'off')) showCredit();
      ws.send(JSON.stringify({ type: 'hello', info: deviceInfo() }));
    } else if (m.type === 'control') {
      handleControl(m.id, m.cmd || {});
    } else if (m.type === 'items') {
      items = m.items;
      renderBoard();
      const cur = items.find((i) => i.id === currentId);
      // the open item was deleted, or archived from the Active view: move to the next active item
      if (!cur || (cur.archivedAt && boardView === 'active')) open(firstActive());
      else if (stage && JSON.stringify(cur.marks) !== JSON.stringify(stage.item.marks)) { stage.item.marks = cur.marks; stage.redraw(); }
      if (cur?.kind === 'model' && stage?.updateModel && (cur.modelRevision || 0) > stage.modelRevision) stage.updateModel(cur);
      if (cur) renderMsg(cur);
      renderActivity();
    } else if (m.type === 'activity') {
      activity = m.entries || []; renderActivity();
    } else if (m.type === 'focus') {
      open(m.id); if (navigator.vibrate) navigator.vibrate(30);
    } else if (m.type === 'waiting') {
      waiting = m.items; renderWaiting(); renderBoard();
    }
  };
}

// ---------- unified agent panel ----------
const renderActivity = () => agentPanel.render();

// ---------- board ----------
const NARROW = 900;
const icon = (id) => `<svg><use href="#i-${id}"/></svg>`;
// Board management: Active / Archived views, pinned items first, a ⋯ menu per item, Select mode.
let boardView = 'active', selecting = false;
const selected = new Set();
const shown = () => items.filter((i) => (boardView === 'archived') === !!i.archivedAt)
  .sort((a, b) => (!!b.pinned - !!a.pinned) || (Date.parse(b.createdAt) - Date.parse(a.createdAt)));
const firstActive = () => items.filter((i) => !i.archivedAt).sort((a, b) => (!!b.pinned - !!a.pinned) || (Date.parse(b.createdAt) - Date.parse(a.createdAt)))[0]?.id || null;
async function manage(action, ids) {
  if (!ids.length) return;
  if (action === 'delete' && !confirm(ids.length === 1 ? `Delete “${itemTitle(items.find((i) => i.id === ids[0]) || {})}” and its feedback? This cannot be undone.` : `Delete ${ids.length} items and their feedback? This cannot be undone.`)) return;
  try {
    const r = await fetch('/api/items/manage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ids }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
    const n = j.ids.length, what = n === 1 ? '1 item' : `${n} items`;
    toast({ archive: `Archived ${what}`, restore: `Restored ${what}`, delete: `Deleted ${what}`, pin: 'Pinned', unpin: 'Unpinned' }[action]);
    selected.clear(); setSelecting(false);
  } catch (e) { toast('Could not update the board: ' + e.message, true); }
}
function setView(v) {
  boardView = v; selected.clear(); setSelecting(false);
  $('#view-active').classList.toggle('active', v === 'active'); $('#view-archived').classList.toggle('active', v === 'archived');
  $('#view-active').setAttribute('aria-selected', v === 'active'); $('#view-archived').setAttribute('aria-selected', v === 'archived');
  renderBoard();
}
function setSelecting(on) {
  selecting = on; if (!on) selected.clear();
  $('#select-btn').textContent = on ? 'Done' : 'Select';
  $('#board').classList.toggle('selecting', on);
  renderBoard();
}
function itemMenu(it, anchor) {
  const menu = $('#item-menu'); menu.innerHTML = '';
  const row = (label, ico, fn, danger) => {
    const b = document.createElement('button'); b.className = 'menu-row' + (danger ? ' danger' : ''); b.setAttribute('role', 'menuitem');
    const s = document.createElement('span'); s.textContent = label; b.append(s); b.insertAdjacentHTML('beforeend', icon(ico));
    b.onclick = (e) => { e.stopPropagation(); menu.hidden = true; fn(); };
    menu.append(b);
  };
  if (!it.archivedAt) row(it.pinned ? 'Unpin' : 'Pin to top', 'pushpin', () => manage(it.pinned ? 'unpin' : 'pin', [it.id]));
  row(it.archivedAt ? 'Restore' : 'Archive', it.archivedAt ? 'restore' : 'archive', () => manage(it.archivedAt ? 'restore' : 'archive', [it.id]));
  row('Delete…', 'trash', () => manage('delete', [it.id]), true);
  const r = anchor.getBoundingClientRect(), side = $('#board').getBoundingClientRect();
  menu.hidden = false;
  menu.style.top = Math.min(r.bottom - side.top + 4, side.height - menu.offsetHeight - 8) + 'px';
}
function renderBoard() {
  const ul = $('#items'); ul.innerHTML = '';
  const list = shown(), nArch = items.filter((i) => i.archivedAt).length;
  $('#archived-count').textContent = nArch ? ` ${nArch}` : '';
  $('#items-empty').hidden = list.length > 0;
  $('#items-empty').textContent = boardView === 'archived' ? 'Nothing archived. Items untouched for a week move here on their own.' : 'No active items.';
  for (const id of [...selected]) if (!list.some((i) => i.id === id)) selected.delete(id);
  $('#bulk-bar').hidden = !selecting;
  $('#bulk-count').textContent = `${selected.size} selected`;
  $('#bulk-archive').textContent = boardView === 'archived' ? 'Restore' : 'Archive';
  $('#bulk-archive').disabled = $('#bulk-delete').disabled = !selected.size;
  $('#select-btn').hidden = !list.length && !selecting;
  if (boardView === 'archived' && nArch && !selecting) {
    const li = document.createElement('li'); li.className = 'purge';
    const b = document.createElement('button'); b.className = 'text-btn danger'; b.textContent = nArch === 1 ? 'Delete the archived item…' : `Delete all ${nArch} archived items…`;
    b.onclick = () => manage('delete', items.filter((i) => i.archivedAt).map((i) => i.id));
    li.append(b); ul.append(li);
  }
  for (const it of list) {
    const li = document.createElement('li');
    li.className = (it.id === currentId ? 'active' : '') + (selected.has(it.id) ? ' picked' : '');
    if (selecting) {
      const box = document.createElement('span'); box.className = 'pick'; box.setAttribute('aria-hidden', 'true');
      if (selected.has(it.id)) box.innerHTML = icon('check');
      li.append(box);
    }
    const th = document.createElement('div'); th.className = 'thumb';
    if (it.kind === 'image') th.style.backgroundImage = `url("${it.src}")`;
    else if (it.kind === 'model') { th.classList.add('model'); th.innerHTML = icon('cube'); }
    else { th.style.background = it.background || '#fff'; th.style.color = '#8e8e93'; th.innerHTML = icon('scribble'); }
    const meta = document.createElement('div'); meta.className = 'meta';
    const t = document.createElement('div'); t.className = 't'; t.textContent = itemTitle(it);
    const s = document.createElement('div'); s.className = 's';
    const who = document.createElement('b'); who.textContent = it.from === 'user' ? 'You' : 'Agent'; if (it.from === 'user') who.className = 'you';
    s.append(who, ` · ${ago(it.createdAt)}`);
    meta.append(t, s);
    if (it.feedback?.length) {
      const fb = document.createElement('div'); fb.className = 'fb';
      for (const f of it.feedback.slice(-5)) {
        if (!f.imageUrl) continue;
        const im = document.createElement('img'); im.src = f.imageUrl; im.loading = 'lazy';
        if (!f.consumed) im.classList.add('unread');
        im.title = deliveryReceipt(f).label;
        im.onclick = (e) => { e.stopPropagation(); lightbox(f.imageUrl, f.note); };
        fb.append(im);
      }
      meta.append(fb);
    }
    const trail = document.createElement('div'); trail.className = 'trail';
    if (waiting.includes(it.id) || (waiting.includes('*') && it.id === items[0]?.id)) { const w = document.createElement('span'); w.className = 'wait-dot'; w.title = 'Agent waiting'; trail.append(w); }
    if (it.feedback?.length) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = it.feedback.length; b.title = 'Rounds sent'; trail.append(b); }
    if (it.pinned) { const p = document.createElement('span'); p.className = 'pinned'; p.title = 'Pinned'; p.innerHTML = icon('pushpin'); trail.append(p); }
    if (!selecting) {
      const more = document.createElement('button'); more.className = 'glyph more'; more.setAttribute('aria-label', `More for ${itemTitle(it)}`); more.innerHTML = icon('more');
      more.onclick = (e) => { e.stopPropagation(); itemMenu(it, more); };
      trail.append(more);
    }
    li.append(th, meta, trail);
    li.onclick = () => {
      if (selecting) { selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id); renderBoard(); return; }
      open(it.id); if (innerWidth < NARROW) $('#board').classList.remove('open');
    };
    ul.append(li);
  }
}
const itemTitle = (it) => it.title || it.message?.split('\n')[0] || (it.kind === 'blank' ? 'Sketch' : it.kind === 'model' ? '3D model' : 'Image');
const ago = (iso) => {
  const s = (Date.now() - new Date(iso)) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
};
function renderMsg(it) {
  $('#msg-title').textContent = it ? itemTitle(it) : 'RiffPad';
  $('#nav-sub').textContent = it ? `${it.from === 'user' ? 'You' : 'Agent'} · ${it.kind === 'model' ? (it.format || '3d').toUpperCase() + ' model' : it.kind === 'blank' ? 'Sketch' : 'Image'}` : '';
  agentPanel.render();
}
function renderWaiting() {
  agentPanel.render();
}

// ---------- open an item ----------
// Opening is async (the 3D viewer loads lazily). A new item arrives as both an
// 'items' and a 'focus' message, so open() can run twice at once: only the
// latest call may create a stage, or two stages handle every Pencil stroke.
let openSeq = 0;
async function open(id) {
  if (id === currentId && stage) return;
  const seq = ++openSeq;
  stage?.destroy(); stage = null;
  currentId = id;
  const it = items.find((i) => i.id === id);
  $('#empty').hidden = !!it; $('#tools').hidden = !it; $('#sendbar').hidden = !it;
  $('#wire-toggle').hidden = $('#fov-chip').hidden = it?.kind !== 'model';
  renderMsg(it); renderBoard(); renderWaiting();
  if (!it) return;
  const d = draftOf(id);
  $('#note').value = d.note || ''; autoGrow(); renderChips();
  wsSend({ type: 'opened', itemId: id });
  const hooks = { rendered: (r) => wsSend({ type: 'rendered', itemId: id, ...r }), changed: () => saveDrafts(), haptic: () => navigator.vibrate?.(12), insets: () => {
    const st = $('#stage').getBoundingClientRect();
    const topEl = $('#navbar');
    const dock = [...document.querySelectorAll('#dock > :not([hidden])')].map((e) => e.getBoundingClientRect().top);
    return { top: Math.max(0, topEl.getBoundingClientRect().bottom - st.top + 8), bottom: dock.length ? Math.max(0, st.bottom - Math.min(...dock) + 8) : 0 };
  }, commit, askLabel: (x, y) => askLabel(x, y).then((v) => { setTimeout(saveDrafts, 0); return v; }), toast };
  const item = { ...it, marks: it.marks || [] };
  if (it.kind === 'model') {
    try { Stage3D ||= (await import('./stage3d.js')).Stage3D; }
    catch (e) { toast('3D viewer failed to load: ' + e.message, true); return; }
    if (currentId !== id || seq !== openSeq) return;
    try { stage = new Stage3D($('#stage'), item, d, ui, hooks); }
    catch (e) { $('#stage').querySelectorAll('canvas').forEach((c) => c.remove()); $('#empty').hidden = false; $('#empty').textContent = 'This browser cannot show 3D (WebGL is unavailable).'; $('#tools').hidden = true; }
  } else stage = new (nativeStage2D() ? NativeStage2D : Stage2D)($('#stage'), item, d, ui, hooks);   // the iPad app draws 2D natively
  reportRendered(id, stage);
}

// Tell the hub when the item has finished rendering (or failed), so the agent's
// show call returns a definite answer.
function reportRendered(id, st) {
  if (!st) return wsSend({ type: 'rendered', itemId: id, revision: 0, ok: false, error: 'this iPad cannot show 3D (WebGL unavailable)' });
  Promise.resolve(st.ready).then(() => {
    if (stage !== st) return;
    wsSend({ type: 'rendered', itemId: id, revision: st.modelRevision || 0, ok: !st.loadError, ...(st.loadError ? { error: st.loadError } : {}) });
  });
}

// ---------- undo model ----------
function commit(a) {
  const d = draftOf(currentId);
  if (a.op === 'add' && !a.applied) d[a.kind].push(a.obj);
  if (a.op === 'remove' && !a.applied) for (const o of a.objs) { const i = d[a.kind].indexOf(o); if (i >= 0) d[a.kind].splice(i, 1); }
  d.undo.push(a); d.redo.length = 0;
  saveDrafts();
}
function apply(a, reverse) {
  const d = draftOf(currentId);
  const add = (kind, objs) => d[kind].push(...objs);
  const del = (kind, objs) => { for (const o of objs) { const i = d[kind].indexOf(o); if (i >= 0) d[kind].splice(i, 1); } };
  if (a.op === 'add') (reverse ? del : add)(a.kind, [a.obj]);
  else if (a.op === 'remove') (reverse ? add : del)(a.kind, a.objs);
  else if (a.op === 'clear') { if (reverse) { add('strokes', a.strokes); add('pins', a.pins); } else { d.strokes.length = 0; d.pins.length = 0; } }
}
function undo() { const d = draftOf(currentId); const a = d.undo.pop(); if (!a) return; apply(a, true); d.redo.push(a); stage?.redraw(); saveDrafts(); }
function redo() { const d = draftOf(currentId); const a = d.redo.pop(); if (!a) return; apply(a, false); d.undo.push(a); stage?.redraw(); saveDrafts(); }
function clearMine() {
  const d = draftOf(currentId); if (!d.strokes.length && !d.pins.length) return;
  const a = { op: 'clear', strokes: [...d.strokes], pins: [...d.pins] };
  apply(a, false); d.undo.push(a); d.redo.length = 0; stage?.redraw(); saveDrafts();
}

// ---------- pin label popover ----------
function askLabel(x, y) {
  return new Promise((resolve) => {
    const pop = $('#pin-pop'), inp = $('#pin-label');
    pop.hidden = false; inp.value = '';
    pop.style.left = Math.min(x + 16, innerWidth - 320) + 'px';
    pop.style.top = Math.min(y - 20, innerHeight - 70) + 'px';
    setTimeout(() => inp.focus(), 30);
    const done = (v) => { pop.hidden = true; inp.onkeydown = null; $('#pin-ok').onclick = null; document.removeEventListener('pointerdown', outside, true); resolve(v); };
    const outside = (e) => { if (!pop.contains(e.target)) done(inp.value.trim() || null); };
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(inp.value.trim() || null); if (e.key === 'Escape') done(null); };
    $('#pin-ok').onclick = () => done(inp.value.trim() || null);
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  });
}

// ---------- send ----------
async function send() {
  if (!stage) return;
  const btn = $('#send');
  // Send while recording: finish the clip and wait for its transcript first.
  if (rec || draftOf(currentId).voice?.some((c) => c.pending)) {
    if (btn.classList.contains('busy')) return;
    btn.disabled = true; btn.classList.add('busy');
    if (rec) await stopRec();
    await Promise.all((draftOf(currentId).voice || []).filter((c) => c.pending).map((c) => c.done));
    btn.disabled = false; btn.classList.remove('busy');
  } btn.disabled = true; btn.classList.add('busy');
  try {
    const d = draftOf(currentId);
    const out = await stage.export();
    const note = $('#note').value.trim();
    const r = await fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ itemId: currentId, note, voice: (d.voice || []).filter((c) => !c.pending), ...out }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
    const sent = await r.json();
    // Start the next round clean.
    d.strokes.length = 0; d.pins.length = 0; d.undo.length = 0; d.redo.length = 0; d.note = ''; d.voice = (d.voice || []).filter((c) => c.pending); renderChips();
    $('#note').value = ''; autoGrow();
    stage.redraw(); saveDrafts();
    toast(deliveryReceipt(sent.feedback)?.label || 'Saved on board');
  } catch (e) { toast('Send failed: ' + e.message, true); }
  finally { btn.disabled = false; btn.classList.remove('busy'); }
}

// ---------- new threads from the iPad ----------
async function createItem(body) {
  const r = await fetch('/api/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: 'user', ...body }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status);
  return j.item;
}
const fileB64 = (file) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
async function downscale(file, max = 2400) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp || Math.max(bmp.width, bmp.height) <= max && file.size < 6e6) return { data: await fileB64(file), format: file.name.split('.').pop().toLowerCase().replace('jpeg', 'jpg').replace('heic', 'jpg') };
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return { data: c.toDataURL('image/jpeg', 0.9), format: 'jpg' };
}

// ---------- toolbar ----------
function buildTools() {
  const cs = $('#colors');
  for (const c of COLORS) {
    const b = document.createElement('button'); b.className = 'sw' + (c === ui.color ? ' active' : ''); b.style.background = c;
    b.onclick = () => { ui.color = c; cs.querySelectorAll('.sw').forEach((x) => x.classList.toggle('active', x === b)); if (ui.tool === 'eraser') setTool('pen'); };
    cs.append(b);
  }
  document.querySelectorAll('.tool').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  const sz = $('#sizes');
  for (const w of [2, 4, 8, 14]) {
    const b = document.createElement('button'); b.className = 'sz' + (w === ui.width ? ' active' : ''); b.title = `Width ${w}`;
    const dot = document.createElement('i'); const d = Math.min(4 + w * 0.9, 17); dot.style.width = dot.style.height = d + 'px';
    b.append(dot);
    b.onclick = () => { ui.width = w; sz.querySelectorAll('.sz').forEach((x) => x.classList.toggle('active', x === b)); };
    sz.append(b);
  }
  $('#undo').onclick = undo; $('#redo').onclick = redo; $('#clear').onclick = clearMine;
  $('#fit').onclick = () => stage?.fit();
  const fb = $('#finger'); fb.classList.toggle('on', ui.fingerDraw);
  fb.onclick = () => { ui.fingerDraw = !ui.fingerDraw; ui.penSeen = false; fb.classList.toggle('on', ui.fingerDraw); toast(ui.fingerDraw ? 'Finger draws (until the Pencil is used)' : 'Fingers navigate, Pencil draws'); };
  const ab = $('#agent-marks');
  ab.onclick = () => { ui.showAgent = !ui.showAgent; ab.classList.toggle('on', ui.showAgent); stage?.redraw(); };
  $('#send').onclick = send;
  // Inside the iPad app: its own menu (the paired computer, pair with another).
  if (native) { const am = $('#app-menu'); am.hidden = false; am.onclick = () => { const b = am.getBoundingClientRect(); nativeCall('menu', { rect: [b.left, b.top, b.width, b.height] }); }; }
  $('#wire-toggle').setAttribute('aria-pressed', String(!!ui.wireframe));
  $('#wire-toggle').onclick = () => setWireframe(!ui.wireframe);
  $('#fov').oninput = (e) => setFov(Number(e.target.value)); $('#fov').ondblclick = () => setFov(40);
  setFov(ui.fov);
  setupCredit();
  setupShapes();
  $('#mic').onclick = () => (rec ? stopRec() : startRec());
  $('#sheet-close').onclick = () => ($('#sheet').hidden = true);
  $('#sheet').onclick = (e) => { if (e.target.id === 'sheet') $('#sheet').hidden = true; };
  $('#sheet-file').onclick = () => { $('#sheet').hidden = true; $('#voice-file').click(); };
  $('#voice-file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f && currentId) transcribeClip(f, currentId, null); };
  $('#toggle-board').onclick = () => $('#board').classList.toggle('open');
  $('#view-active').onclick = () => setView('active');
  $('#view-archived').onclick = () => setView('archived');
  $('#select-btn').onclick = () => setSelecting(!selecting);
  $('#bulk-archive').onclick = () => manage(boardView === 'archived' ? 'restore' : 'archive', [...selected]);
  $('#bulk-delete').onclick = () => manage('delete', [...selected]);
  document.addEventListener('pointerdown', (e) => { const m = $('#item-menu'); if (!m.hidden && !m.contains(e.target)) m.hidden = true; }, true);
  $('#scrim').onclick = () => $('#board').classList.remove('open');
  const menu = $('#new-menu');
  $('#new-btn').onclick = (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !$('#new-btn').contains(e.target)) menu.hidden = true; }, true);
  menu.addEventListener('click', () => setTimeout(() => (menu.hidden = true), 0));
  $('#note').addEventListener('input', () => { autoGrow(); if (currentId) { draftOf(currentId).note = $('#note').value; saveDrafts(); } });

  $('#new-sketch').onclick = async () => {
    const r = $('#stage').getBoundingClientRect();
    try { const it = await createItem({ kind: 'blank', title: 'Sketch', width: Math.round(r.width * 1.5), height: Math.round(r.height * 1.5) }); pendingOpen = it.id; } catch (e) { toast(e.message, true); }
  };
  $('#new-image').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { toast('Uploading…'); const { data, format } = await downscale(f); const it = await createItem({ kind: 'image', title: f.name, data, format }); pendingOpen = it.id; } catch (err) { toast(err.message, true); }
  };
  $('#new-model').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { toast('Uploading…'); const fmt = f.name.split('.').pop().toLowerCase(); const it = await createItem({ kind: 'model', title: f.name, data: await fileB64(f), format: fmt, upAxis: ['stl', 'ply'].includes(fmt) ? 'z' : 'y' }); pendingOpen = it.id; } catch (err) { toast(err.message, true); }
  };

  // Keyboard shortcuts (iPad Magic Keyboard / desktop).
  addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea')) { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (e.key === 'p') setTool('pen'); else if (e.key === 'h') setTool('marker'); else if (e.key === 'e') setTool('eraser'); else if (e.key === 'n') setTool('pin');
    else if (e.key === 'f') stage?.fit();
    else if (e.key === 'w' && stage?.setWireframe) setWireframe(!ui.wireframe);
  });
  // Stop iOS page gestures (pinch-zoom of the whole page, double-tap zoom).
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });
}
let pendingOpen = null;
const origOpen = open;
// Open a thread the user just created once the hub echoes it back.
setInterval(() => { if (pendingOpen && items.some((i) => i.id === pendingOpen)) { origOpen(pendingOpen); pendingOpen = null; } }, 150);

// ---------- voice notes (recorded here; Desert Ant voz transcribes on the hub, or here when the hub cannot) ----------
let rec = null, voiceSide = null;   // 'browser': this iPad transcribes (the hub says so in its hello)
// In the RiffPad iPad app the microphone and Voz are native: no certificate ritual, no browser model.
// The app answers these calls (WKScriptMessageHandlerWithReply) and pushes the input level.
const native = window.webkit?.messageHandlers?.riffpadNative;
const nativeCall = (cmd, args = {}) => native.postMessage({ cmd, ...args });
// Where the app's voice model stands ({ state: downloading | loading | ready, progress }), so a note that
// waits for it can say why.
let nativeVoice = null;
const voiceListeners = new Set();
window.__riffpadVoice = (v) => { nativeVoice = v; voiceListeners.forEach((fn) => fn(v)); };
const voiceLabel = (v) => v?.state === 'downloading' ? `Getting the voice model (first time only)… ${Math.round((v.progress || 0) * 100)}%`
  : v?.state === 'loading' ? 'Preparing the voice model (the first time takes up to a minute)…' : 'Transcribing…';
if (native) nativeCall('status').then((s) => { nativeVoice ||= s?.voice || null; }).catch(() => {});
window.__riffpadLevel = (v) => { if (rec?.native) $('#mic').style.setProperty('--lvl', (1 + Math.min(1, v) * 0.35).toFixed(3)); };
const fmtTime = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function renderChips() {
  const box = $('#voice-chips'); box.innerHTML = '';
  const clips = currentId ? draftOf(currentId).voice || [] : [];
  box.hidden = !clips.length;
  for (const c of clips) {
    const el = document.createElement('div'); el.className = 'vchip' + (c.pending ? ' pending' : '');
    el.innerHTML = '<svg><use href="#i-wave"/></svg><span></span><em></em>';
    el.querySelector('span').textContent = c.pending ? (c.stage || 'Transcribing…') : (c.text || '(no speech found)');
    el.querySelector('em').textContent = c.durationSec ? fmtTime(c.durationSec * 1000) : '';
    if (!c.pending) {
      const x = document.createElement('button'); x.innerHTML = '<svg><use href="#i-xmark"/></svg>'; x.title = 'Remove voice note';
      x.onclick = () => { const d = draftOf(currentId); d.voice = d.voice.filter((v) => v !== c); saveDrafts(); renderChips(); };
      el.append(x);
    }
    box.append(el);
  }
}
async function startRec() {
  if (native) {
    try { await nativeCall('start'); } catch (e) { return toast('Microphone: ' + (e.message || e), true); }
    rec = { native: true, itemId: currentId, startedAt: Date.now() };
    const mic = $('#mic'); mic.classList.add('rec'); mic.setAttribute('aria-label', 'Stop recording');
    const tick = () => { if (rec?.native) { $('#mic-time').textContent = fmtTime(Date.now() - rec.startedAt); rec.raf = requestAnimationFrame(tick); } };
    return tick();
  }
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return showMicSheet();
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { return toast('Microphone blocked: ' + e.message, true); }
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((m) => window.MediaRecorder?.isTypeSupported?.(m));
  const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : {});
  const chunks = []; mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  mr.start(1000);
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Uint8Array(an.fftSize);
  rec = { mr, stream, chunks, ctx, itemId: currentId, startedAt: Date.now() };
  // Load the voice model while the user talks, so the transcript is quick when they stop.
  if (voiceSide === 'browser') import('/app/voz.js').then((v) => v.loadVoz()).catch(() => {});
  const mic = $('#mic'); mic.classList.add('rec'); mic.setAttribute('aria-label', 'Stop recording');
  const tick = () => {
    if (!rec) return;
    an.getByteTimeDomainData(buf); let sum = 0; for (const v of buf) sum += ((v - 128) / 128) ** 2;
    mic.style.setProperty('--lvl', (1 + Math.min(1, Math.sqrt(sum / buf.length) * 4) * 0.35).toFixed(3));
    $('#mic-time').textContent = fmtTime(Date.now() - rec.startedAt);
    rec.raf = requestAnimationFrame(tick);
  };
  tick();
}
async function stopRec() {
  const r = rec; rec = null; if (!r) return;
  cancelAnimationFrame(r.raf);
  const mic = $('#mic'); mic.classList.remove('rec'); mic.style.removeProperty('--lvl'); mic.setAttribute('aria-label', 'Record a voice note');
  if (r.native) {
    let out; try { out = await nativeCall('stop'); } catch (e) { return toast('Microphone: ' + (e.message || e), true); }
    if (out.durationMs < 600) return toast('Too short, hold on a little longer', true);
    return transcribeClip(out.audio, r.itemId, r.startedAt);
  }
  await new Promise((res) => { r.mr.onstop = res; r.mr.stop(); });
  r.stream.getTracks().forEach((t) => t.stop()); r.ctx.close().catch(() => {});
  const blob = new Blob(r.chunks, { type: r.mr.mimeType || 'audio/mp4' });
  if (Date.now() - r.startedAt < 600 || blob.size < 800) return toast('Too short, hold on a little longer', true);
  return transcribeClip(blob, r.itemId, r.startedAt);
}
// blob: a recorded Blob or File, or a data URL from the native app.
async function transcribeClip(blob, itemId, startedAt) {
  const d = draftOf(itemId);
  const clip = { pending: true, startedAt };
  let finished; clip.done = new Promise((res) => { finished = res; });
  d.voice = [...(d.voice || []), clip]; renderChips();
  $('#mic').classList.add('busy');
  try {
    const audio = typeof blob === 'string' ? blob : await fileB64(blob), post = (body) => fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const stage = (text) => { clip.stage = text; if (itemId === currentId) renderChips(); };
    let r, j;
    if (native) {
      // The app transcribes with Voz on the Neural Engine; the hub stores the clip and the transcript.
      try {
        const onVoice = (v) => { if (clip.pending) stage(voiceLabel(v)); };
        stage(voiceLabel(nativeVoice)); voiceListeners.add(onVoice);
        let transcript;
        try { transcript = await nativeCall('transcribe', { audio }); } finally { voiceListeners.delete(onVoice); }
        delete clip.stage;
        r = await post({ audio, transcript: { ...transcript, by: 'native' } }); j = await r.json();
      } catch (e) {
        console.warn('voice: the app could not transcribe, asking the hub', e);
        stage('Transcribing on your computer…');
        r = await post({ audio, viaHub: true }); j = await r.json(); delete clip.stage;
      }
    } else { r = await post({ audio }); j = await r.json(); }
    if (!native && r.status === 501 && j.browser) {
      // The hub cannot transcribe: do it here, then hand the clip and its transcript to the hub.
      const voz = await import('/app/voz.js');
      voz.onVozProgress((p) => { if (clip.pending && p.stage === 'model') stage('Getting the voice model (first time only)…'); if (clip.pending && p.stage === 'ready') stage('Transcribing…'); });
      stage('Starting voice recognition…');
      const canFallBack = j.hubFallback;
      try {
        const transcript = await voz.transcribeLocal(blob);
        delete clip.stage;
        r = await post({ audio, transcript }); j = await r.json();
      } catch (e) {
        // This iPad could not do it (memory, download, an old browser): let the computer try.
        if (!canFallBack) throw e;
        console.warn('voice: iPad transcription failed, using the hub', e);
        stage('Transcribing on your computer…');
        r = await post({ audio, viaHub: true }); j = await r.json(); delete clip.stage;
      }
    }
    if (!r.ok) throw new Error(j.error || r.status);
    Object.assign(clip, { id: j.id, text: j.text, durationSec: j.durationSec, words: j.words, sentences: j.sentences, audioPath: j.audioPath, audioUrl: j.audioUrl });
    delete clip.pending;
    if (j.text) {
      d.note = (d.note ? d.note.replace(/\s*$/, ' ') : '') + j.text;
      if (itemId === currentId) { $('#note').value = d.note; autoGrow(); }
    } else toast('No speech found in that recording', true);
  } catch (e) {
    d.voice = d.voice.filter((c) => c !== clip);
    toast('Transcription failed: ' + e.message, true);
  } finally {
    if (!(d.voice || []).some((c) => c.pending)) $('#mic').classList.remove('busy');
    delete clip.done; finished();
    saveDrafts(); renderChips();
  }
}
async function showMicSheet() {
  $('#sheet').hidden = false;
  try {
    const j = await (await fetch('/api/links')).json();
    const l = j.links.find((x) => location.hostname === new URL(x.http).hostname) || j.links[0];
    if (l?.httpsWithToken) $('#https-link').href = l.httpsWithToken;
  } catch {}
}

// ---------- remote control from the agent ----------
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
async function handleControl(id, cmd) {
  let r = { ok: true };
  try {
    const a = cmd.action || 'snapshot';
    if (a === 'open') {
      if (!items.some((i) => i.id === cmd.itemId)) throw new Error('no such item ' + cmd.itemId);
      await open(cmd.itemId);
    } else if (a === 'view') {
      await stage?.ready; if (!stage) throw new Error('nothing open');
      stage.setView(cmd);
    } else if (a === 'fit') {
      await stage?.ready; stage?.fit();
    } else if (a === 'ui') {
      if (cmd.sidebar != null) $('#board').classList.toggle('open', !!cmd.sidebar);
      if (cmd.showAgent != null && cmd.showAgent !== ui.showAgent) $('#agent-marks').click();
      if (cmd.fingerDraw != null && cmd.fingerDraw !== ui.fingerDraw) $('#finger').click();
      if (cmd.tool) setTool(cmd.tool);
      if (cmd.color) { ui.color = cmd.color; document.querySelectorAll('.sw').forEach((x) => x.classList.toggle('active', x.style.background && sameColor(x.style.background, cmd.color))); }
      if (cmd.width) ui.width = cmd.width;
      if (cmd.callout != null) agentPanel.setOpen(!!cmd.callout);
      if (cmd.wireframe != null) setWireframe(!!cmd.wireframe);
      if (cmd.fov != null) setFov(Number(cmd.fov));
    } else if (a === 'toast') {
      toast(cmd.text || '');
    } else if (a === 'reload') {
      setTimeout(() => location.reload(), 150);
      return wsSend({ type: 'reply', id, ok: true });
    } else if (a !== 'snapshot') throw new Error('unknown action ' + a);
    await stage?.ready;
    await nextFrame(); await new Promise((res) => setTimeout(res, cmd.settleMs ?? 250));
    if (cmd.snapshot !== false) Object.assign(r, await snapshot());
  } catch (e) { r = { ok: false, error: String(e.message || e) }; }
  wsSend({ type: 'reply', id, ...r });
}
function sameColor(css, hex) { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = css; const a = c.fillStyle; c.fillStyle = hex; return a === c.fillStyle; }
let pageLoads = 1;
try { pageLoads = Number(sessionStorage.getItem('riffpad.loads') || 0) + 1; sessionStorage.setItem('riffpad.loads', String(pageLoads)); } catch {}
async function snapshot() {
  const it = items.find((i) => i.id === currentId);
  const d = currentId ? draftOf(currentId) : null;
  const out = {
    state: {
      item: it ? { id: it.id, title: itemTitle(it), kind: it.kind, format: it.format, from: it.from, message: it.message } : null,
      tool: ui.tool, color: ui.color, width: ui.width, fingerDraw: ui.fingerDraw, showAgentMarks: ui.showAgent, penSeen: ui.penSeen,
      sidebarOpen: $('#board').classList.contains('open'), wireframe: !!ui.wireframe, fov: ui.fov, calloutCollapsed: !agentPanel.state().open,
      draft: d ? { strokes: d.strokes.length, pins: d.pins.length, voiceNotes: (d.voice || []).length, recording: !!rec, note: $('#note').value } : null, secureContext: window.isSecureContext, nativeShell: !!native,
      agentPanel: agentPanel.state(), agentWaiting: waiting, agentActivity: { open: !$('#activity-panel').hidden, count: activity.length, latest: activity.at(-1) || null }, boardItems: items.length, ...deviceInfo(),
    },
  };
  if (stage?.snapshot) { const s = await stage.snapshot(); out.image = s.image; if (s.view) out.state.view = s.view; }
  if (native) out.state.nativeApp = await nativeCall('status').catch(() => null);   // e.g. how often iOS ended the web process
  out.state.pageLoads = pageLoads;   // in this tab; more than the reloads you asked for means the browser reloaded it (memory)
  return out;
}

// ---------- Desert Ant Labs credit ----------
// Shapes and Voz are Desert Ant Labs models, and their licence asks for a credit users can find. The
// sidebar button shows whenever one of them is in use here; its sheet says what each does and where it runs.
function showCredit() { $('#credit').hidden = false; }
function creditStates() {
  const sh = !ui.shapes ? 'Not installed on this computer' : { ready: 'Ready on this device', loading: 'Loading…', idle: 'Loads on your first stroke' }[shapesState()];
  const vz = native ? (nativeVoice?.state === 'downloading' ? `Getting the model… ${Math.round((nativeVoice.progress || 0) * 100)}%` : nativeVoice?.state === 'ready' ? 'Ready in the iPad app' : 'Runs in the iPad app')
    : voiceSide === 'browser' ? 'Runs on this device' : voiceSide === 'hub' ? 'Runs on your computer' : 'Turned off';
  $('#da-shapes-state').textContent = sh; $('#da-voz-state').textContent = vz;
}
function setupCredit() {
  const sheet = $('#da-sheet'), btn = $('#credit');
  const close = () => { if (sheet.hidden) return; sheet.hidden = true; voiceListeners.delete(creditStates); btn.focus(); };
  btn.onclick = () => { creditStates(); voiceListeners.add(creditStates); sheet.hidden = false; $('#da-close').focus(); };
  $('#da-close').onclick = close;
  sheet.onclick = (e) => { if (e.target === sheet) close(); };
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  onShapesState(() => { if (!sheet.hidden) creditStates(); });
}

// ---------- shape snapping (Desert Ant Shapes, loaded on first use) ----------
async function setupShapes() {
  ui.shapes = false;
  let st; try { st = await (await fetch('/api/status')).json(); } catch { return; }
  if (!st.shapes) return;
  ui.shapes = localStorage.getItem('riffpad.shapes') === 'auto' ? 'auto' : 'hold';
  const btn = $('#shapes'); btn.hidden = false; showCredit();
  const paint = () => {
    btn.classList.toggle('on', ui.shapes === 'auto');
    btn.classList.toggle('loading', shapesState() === 'loading');
  };
  let lastPct = -1;
  onShapesState((state, extra) => {
    paint();
    if (extra?.error) toast('Shapes failed to load: ' + (extra.error.message || extra.error), true);
    else if (extra?.progress != null) { const pct = Math.round(extra.progress * 100); if (pct >= lastPct + 20) { lastPct = pct; toast(`Loading shapes… ${pct}%`); } }
    else if (state === 'ready') toast(ui.shapes === 'auto' ? 'Shapes ready: they snap when you lift' : 'Shapes ready: hold the Pencil still to snap');
  });
  btn.onclick = () => {
    ui.shapes = ui.shapes === 'auto' ? 'hold' : 'auto';
    try { localStorage.setItem('riffpad.shapes', ui.shapes); } catch {}
    paint(); loadShapes();
    toast(ui.shapes === 'auto' ? 'Auto-snap on: shapes snap when you lift' : 'Auto-snap off: hold the Pencil still to snap');
  };
  // Start loading on the first stroke, so opening the app stays light.
  $('#stage').addEventListener('pointerdown', (e) => { if (ui.shapes && e.pointerType !== 'touch' && shapesState() === 'idle') loadShapes(); }, { capture: true });
  if (ui.shapes === 'auto') loadShapes();
  paint();
}

// ---------- 3D wireframe (top-left toggle; remembered on this device) ----------
// 3D field of view in degrees (top-left slider; remembered on this device). The camera stays
// where it is: a wide angle shows more of a room, a narrow one flattens the view for details.
function setFov(deg) {
  if (!Number.isFinite(deg)) return;
  ui.fov = Math.min(110, Math.max(15, Math.round(deg)));
  try { localStorage.setItem('riffpad.fov', String(ui.fov)); } catch {}
  $('#fov').value = ui.fov; $('#fov-out').textContent = ui.fov + '°';
  stage?.setFov?.(ui.fov);
}
function setWireframe(on) {
  ui.wireframe = on;
  try { localStorage.setItem('riffpad.wireframe', on ? '1' : '0'); } catch {}
  $('#wire-toggle').setAttribute('aria-pressed', String(on));
  stage?.setWireframe?.(on);
}

function setTool(t) { ui.tool = t; document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t)); }
function autoGrow() { const n = $('#note'); n.style.height = 'auto'; n.style.height = Math.min(n.scrollHeight, 140) + 'px'; }

let toastT;
function toast(msg, err) {
  const t = $('#toast'); t.querySelector('span').textContent = msg;
  t.classList.toggle('err', !!err); t.classList.toggle('info', !err && msg.endsWith('…'));
  t.hidden = true; void t.offsetWidth; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), err ? 3500 : 1600);
}
function lightbox(src, cap) {
  const lb = $('#lightbox'); lb.querySelector('img').src = src; lb.querySelector('.cap').textContent = cap || ''; lb.hidden = false;
  lb.onclick = () => (lb.hidden = true);
}

if (innerWidth < NARROW) $('#board').classList.remove('open');
window.riffpad = { get stage() { return stage; }, ui }; // for debugging from the console
buildTools();
connect();
setInterval(renderBoard, 60000);
