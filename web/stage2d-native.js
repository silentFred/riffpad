// 2D stage for the RiffPad iPad app. PencilKit draws, pans and zooms natively behind the page, which
// turns transparent over the stage. This class stays the model: the draft, undo, pins, export and
// snapshot all work as in Stage2D, so a Send carries the same data. In a browser it is never used.
import { Stage2D, applySnap } from './stage2d.js';
import { drawMarks2D } from './draw.js';
import { snapStroke, shapesState, loadShapes } from './snap.js';

const bridge = () => window.webkit?.messageHandlers?.riffpadNative;
export const nativeStage2D = () => !!(bridge() && window.__riffpadNativeCaps?.stage2d);
const MAX_UNDERLAY = 3072;
// Page elements that float over the stage: touches on them stay with the page.
const HOLES = ['#tools', '#sendbar', '#activity-panel', '#pin-pop', '#item-menu', '#new-menu', '#board', '#toast'];
// While one of these is up, the whole stage belongs to the page.
const BLOCK = ['#sheet', '#da-sheet', '#scrim'];
let current = null, n = 0;
const newId = () => `w${Date.now().toString(36)}${(n++).toString(36)}`;
const keyOf = (st) => (st.id ||= newId()) + (st.shape ? ':s' : '');
const visible = (e) => !!e && !e.hidden && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
window.__riffpadS2D = (e) => { if (current && e.id === current.item.id) current.onNative(e); };

export class NativeStage2D extends Stage2D {
  constructor(el, item, draft, ui, hooks) {
    super(el, item, draft, ui, hooks);
    this.canvas.style.visibility = 'hidden'; this.canvas.style.pointerEvents = 'none';
    this.sent = new Set(); this.last = {}; this.holds = new Map();
    current = this;
    this.ready = this.ready.then(() => this.openNative());
  }

  call(cmd, args = {}) { return bridge().postMessage({ cmd, id: this.item.id, ...args }).catch((e) => console.warn('native', cmd, e)); }
  // Send only when it changed.
  push(cmd, args) { const k = JSON.stringify(args); if (this.last[cmd] === k) return; this.last[cmd] = k; this.call(cmd, args); }

  async openNative() {
    if (this.dead) return;
    const stageColor = this.stageColor = getComputedStyle(document.querySelector('#main')).backgroundColor;
    this.underlayKey = this.marksKey();
    const dotColor = getComputedStyle(document.documentElement).getPropertyValue('--dot').trim();
    await this.call('s2d.open', { docW: this.docW, docH: this.docH, underlay: this.underlay(), stageColor, dotColor });
    if (this.dead) { this.call('s2d.close'); return; }
    document.documentElement.classList.add('native2d');
    this.opened = true;
    const later = () => { if (!this.layoutRaf) this.layoutRaf = requestAnimationFrame(() => { this.layoutRaf = 0; this.pushLayout(); this.pushUi(); }); };
    this.mo = new MutationObserver(later);
    this.mo.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
    this.onUi = () => setTimeout(later, 0);
    for (const t of ['click', 'keydown', 'resize']) addEventListener(t, this.onUi, true);
    this.pushLayout(); this.pushUi(); this.pushState();
    this.call('s2d.fit');
  }

  // The image, background and agent marks as one picture under the ink.
  underlay() {
    // Small pictures are drawn larger, so the agent's marks on them stay sharp when zoomed.
    const long = Math.max(this.docW, this.docH), k = long > MAX_UNDERLAY ? MAX_UNDERLAY / long : Math.max(1, 2048 / long);
    const w = Math.round(this.docW * k), h = Math.round(this.docH * k);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.fillStyle = this.item.background || '#ffffff'; x.fillRect(0, 0, w, h);
    if (this.img) x.drawImage(this.img, 0, 0, w, h);
    if (this.ui.showAgent) drawMarks2D(x, this.item.marks, (nx, ny) => [nx * w, ny * h], w, Math.max(1, w / 1200));
    return c.toDataURL('image/jpeg', 0.92);
  }
  marksKey() { return JSON.stringify([this.item.marks, this.ui.showAgent]); }

  pushLayout() {
    if (!this.opened) return;
    const box = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); };
    const { top = 0, bottom = 0 } = this.hooks.insets?.() || {};
    this.push('s2d.layout', {
      rect: box(this.el), insets: [Math.round(top), Math.round(bottom)],
      holes: HOLES.flatMap((s) => [...document.querySelectorAll(s)]).filter(visible).map(box),
      blocked: BLOCK.some((s) => visible(document.querySelector(s))),
    });
  }

  pushUi() {
    if (!this.opened) return;
    const u = this.ui;
    this.push('s2d.ui', { tool: u.tool, color: u.color, width: u.width, fingerDraw: !!u.fingerDraw && !u.penSeen, shapes: u.shapes || '' });
  }

  // The page is the model: it tells the app which strokes and pins exist, in order. Strokes the app
  // drew are known to it by id; anything else (a restored draft, a snapped shape) goes over as points.
  pushState() {
    if (!this.opened) return;
    const add = [];
    for (const st of this.draft.strokes) {
      const key = keyOf(st);
      if (this.sent.has(key)) continue;
      this.sent.add(key);
      add.push({ key, tool: st.shape ? 'shape' : st.tool, color: st.color, width: st.width, paths: [st.points, ...(st.extra || [])] });
    }
    const msg = { order: this.draft.strokes.map(keyOf), add, pins: this.draft.pins.map((p, i) => ({ x: p.x, y: p.y, n: i + 1, label: p.label || '', color: p.color })) };
    const mk = this.marksKey();
    if (mk !== this.underlayKey) { this.underlayKey = mk; msg.underlay = this.underlay(); }
    if (add.length || msg.underlay) { this.last['s2d.state'] = null; this.call('s2d.state', msg); } else this.push('s2d.state', msg);
  }

  // app.js calls this after undo, redo, clear, Send, a pin label and agent mark changes.
  redraw() { if (!this.opened) return super.redraw(); this.pushUi(); this.pushState(); }

  fit() { super.fit(); if (this.opened) this.call('s2d.fit'); }
  setView(v) { super.setView(v); if (this.opened && v.preset !== 'fit' && (v.zoom || v.center)) this.call('s2d.view', { s: this.view.s, tx: this.view.tx, ty: this.view.ty }); }

  onNative(e) {
    if (e.type === 'add') {
      const st = { id: e.stroke, tool: e.tool, color: e.color, width: e.width, points: e.points, t0: e.t0, t1: e.t1 };
      this.sent.add(st.id);
      if (e.pencil && !this.ui.penSeen) { this.ui.penSeen = true; this.pushUi(); }
      this.hooks.commit({ op: 'add', kind: 'strokes', obj: st });
      const snap = (r) => { if (r && this.draft.strokes.includes(st)) { applySnap(st, r); this.hooks.changed?.(); this.redraw(); } };
      const held = this.holds.get(e.gesture); this.holds.clear();
      // Held still: the shape recognized during the hold. Otherwise auto mode snaps after lifting.
      if (held) held.then(snap);
      else if (st.tool === 'pen' && this.ui.shapes === 'auto' && shapesState() === 'ready') {
        snapStroke(st.points, { headLen: 18 / this.view.s, mode: 'auto', minSize: 16 / this.view.s }).then(snap).catch(() => {});
      }
      this.pushState();
    } else if (e.type === 'remove') {
      const objs = this.draft.strokes.filter((st) => e.strokes.includes(st.id));
      if (objs.length) this.hooks.commit({ op: 'remove', kind: 'strokes', objs });
      this.pushState();
    } else if (e.type === 'pin') {
      const pin = { x: e.x, y: e.y, color: this.ui.color, label: '', t: Date.now() };
      this.hooks.commit({ op: 'add', kind: 'pins', obj: pin });
      this.pushState();
      this.hooks.askLabel(e.cx, e.cy).then((label) => { if (label) { pin.label = label; this.redraw(); } });
    } else if (e.type === 'unpin') {
      const pin = this.draft.pins[e.n - 1];
      if (pin) { this.hooks.commit({ op: 'remove', kind: 'pins', objs: [pin] }); this.pushState(); }
    } else if (e.type === 'down') {
      if (this.ui.shapes && shapesState() === 'idle') loadShapes();
    } else if (e.type === 'hold') {
      // The Pencil stayed still at the end of a stroke: recognize it now, show it, keep it for the lift.
      if (!this.ui.shapes || shapesState() !== 'ready') return;
      const r = snapStroke(e.points, { headLen: 18 / this.view.s, mode: 'hold', minSize: 16 / this.view.s }).catch(() => null);
      this.holds.set(e.gesture, r);
      r.then((res) => { if (res && this.holds.get(e.gesture) === r) this.call('s2d.preview', { gesture: e.gesture, paths: res.paths, color: this.ui.color, width: this.ui.width / this.view.s }); });
    } else if (e.type === 'toggleEraser') {
      // Pencil double-tap or squeeze. The palette button keeps the highlight right.
      const to = this.ui.tool === 'eraser' ? this.beforeEraser || 'pen' : 'eraser';
      if (to === 'eraser') this.beforeEraser = this.ui.tool;
      document.querySelector(`.tool[data-tool="${to}"]`)?.click();
    } else if (e.type === 'view') {
      this.view = { s: e.s, tx: e.tx, ty: e.ty };   // what the user sees, for snapshots and snapping
    }
  }

  destroy() {
    this.dead = true;
    if (current === this) current = null;
    this.mo?.disconnect(); cancelAnimationFrame(this.layoutRaf);
    if (this.onUi) for (const t of ['click', 'keydown', 'resize']) removeEventListener(t, this.onUi, true);
    if (this.opened) { this.call('s2d.close'); document.documentElement.classList.remove('native2d'); }
    this.opened = false;
    super.destroy();
  }
}
