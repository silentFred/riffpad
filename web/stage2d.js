// 2D stage: image or blank canvas. Pencil draws, fingers pan and pinch-zoom.
import { drawStrokeScreen, drawPin, drawMarks2D, distToSeg, AGENT_COLOR } from './draw.js';
import { snapStroke, shapeSummary, holdDetector, shapesState } from './snap.js';

const MAX_EXPORT = 2048;

export class Stage2D {
  constructor(el, item, draft, ui, hooks) {
    this.el = el; this.item = item; this.draft = draft; this.ui = ui; this.hooks = hooks;
    this.canvas = document.createElement('canvas');
    el.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.view = { s: 1, tx: 0, ty: 0 };
    this.pointers = new Map();
    this.live = null;
    this.docW = item.width || 1600; this.docH = item.height || 1200;
    this.ready = this.load();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(el);
    this.bind();
  }

  async load() {
    if (this.item.kind === 'image') {
      const img = new Image();
      img.decoding = 'async';
      img.src = this.item.src;
      await img.decode().catch(() => new Promise((r) => { img.onload = r; img.onerror = r; }));
      this.img = img;
      this.docW = img.naturalWidth || this.docW; this.docH = img.naturalHeight || this.docH;
    }
    this.resize(); this.fit();
  }

  resize() {
    const r = this.el.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    this.cw = r.width; this.ch = r.height;
    this.canvas.width = Math.round(r.width * d); this.canvas.height = Math.round(r.height * d);
    this.dpr = d;
    if (!this.fitted) this.fit(); else this.redraw();
  }

  fit() {
    if (!this.cw) return;
    // Leave room for the floating top bar, message and bottom dock.
    const { top = 0, bottom = 0 } = this.hooks.insets?.() || {};
    const h = Math.max(100, this.ch - top - bottom);
    const s = Math.min(this.cw / this.docW, h / this.docH) * 0.95;
    this.view = { s, tx: (this.cw - this.docW * s) / 2, ty: top + (h - this.docH * s) / 2 };
    this.fitted = true;
    this.redraw();
  }

  toDoc(x, y) { const v = this.view; return [(x - v.tx) / v.s, (y - v.ty) / v.s]; }
  toScreen(x, y) { const v = this.view; return [x * v.s + v.tx, y * v.s + v.ty]; }

  redraw() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(this.ctx, this.cw, this.ch, this.dpr, (x, y) => this.toScreen(x, y), this.view.s, true); });
  }

  // Render everything. map: doc px -> target px. s: doc->target scale.
  render(ctx, w, h, dpr, map, s, onScreen) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const [x0, y0] = map(0, 0);
    ctx.save();
    if (onScreen) { ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 18; }
    ctx.fillStyle = this.item.background || '#ffffff';
    ctx.fillRect(x0, y0, this.docW * s, this.docH * s);
    ctx.restore();
    if (this.img) ctx.drawImage(this.img, x0, y0, this.docW * s, this.docH * s);
    const uiScale = onScreen ? 1 : Math.max(1, this.docW / 1200);
    if (this.ui.showAgent) drawMarks2D(ctx, this.item.marks, (nx, ny) => map(nx * this.docW, ny * this.docH), this.docW * s, uiScale);
    const all = this.live ? [...this.draft.strokes, this.live] : this.draft.strokes;
    for (const st of all) for (const pts of [st.points, ...(st.extra || [])]) drawStrokeScreen(ctx, pts.map((p) => [...map(p[0], p[1]), p[2]]), st.color, st.width * s, st.shape ? 'shape' : st.tool);
    this.draft.pins.forEach((p, i) => { const [x, y] = map(p.x, p.y); drawPin(ctx, x, y, i + 1, p.label, p.color, uiScale); });
  }

  bind() {
    const c = this.canvas;
    this.on = {
      down: (e) => this.down(e), move: (e) => this.move(e), up: (e) => this.up(e),
      wheel: (e) => { e.preventDefault(); const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)); this.zoomAt(e.offsetX, e.offsetY, f); },
      ctx: (e) => e.preventDefault(),
    };
    c.addEventListener('pointerdown', this.on.down);
    c.addEventListener('pointermove', this.on.move);
    c.addEventListener('pointerup', this.on.up);
    c.addEventListener('pointercancel', this.on.up);
    c.addEventListener('wheel', this.on.wheel, { passive: false });
    c.addEventListener('contextmenu', this.on.ctx);
  }

  isDraw(e) {
    if (e.pointerType === 'pen') return true;
    if (e.pointerType === 'mouse') return e.button === 0 && !e.altKey;
    return this.ui.fingerDraw && !this.ui.penSeen && this.pointers.size === 0;
  }

  pos(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  down(e) {
    e.preventDefault();
    if (e.pointerType === 'pen') this.ui.penSeen = true;
    this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.pos(e);
    if (this.isDraw(e) && !this.drawId) {
      this.drawId = e.pointerId;
      const [dx, dy] = this.toDoc(x, y);
      const t = this.ui.tool;
      if (t === 'pen' || t === 'marker') {
        this.live = { tool: t, color: this.ui.color, width: this.ui.width / this.view.s, points: [[dx, dy, e.pressure || 0.5]], t0: Date.now() };
        if (t === 'pen' && this.ui.shapes) {
          const live = this.live;
          this.hold = holdDetector(async () => {
            if (this.live !== live || live.shape || shapesState() !== 'ready') return;
            const r = await snapStroke(live.points, { headLen: 18 / this.view.s, mode: 'hold', minSize: 16 / this.view.s });
            if (r && this.live === live) { applySnap(live, r); this.hooks.haptic?.(); this.redraw(); }
          });
          this.hold.start(x, y);
        }
      } else if (t === 'eraser') {
        this.erasing = []; this.eraseAt(x, y);
      } else if (t === 'pin') {
        this.pinAt = [dx, dy, x, y];
      }
      this.redraw();
      return;
    }
    this.pointers.set(e.pointerId, { x, y });
    this.gesture = null;
  }

  move(e) {
    const [x, y] = this.pos(e);
    if (e.pointerId === this.drawId) {
      if (this.live?.shape) return; // snapped: hold still, lift to keep it
      if (this.live) {
        this.hold?.move(x, y);
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
        const r = this.canvas.getBoundingClientRect();
        for (const ce of evs.length ? evs : [e]) {
          const [dx, dy] = this.toDoc(ce.clientX - r.left, ce.clientY - r.top);
          const last = this.live.points[this.live.points.length - 1];
          if (Math.hypot(dx - last[0], dy - last[1]) * this.view.s < 0.8) continue;
          this.live.points.push([dx, dy, ce.pressure || 0.5]);
        }
        this.redraw();
      } else if (this.erasing) this.eraseAt(x, y);
      return;
    }
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const prev = [...this.pointers.values()].map((q) => ({ ...q }));
    p.x = x; p.y = y;
    const cur = [...this.pointers.values()];
    if (cur.length === 1) {
      this.view.tx += cur[0].x - prev[0].x; this.view.ty += cur[0].y - prev[0].y;
    } else if (cur.length >= 2) {
      const c0 = mid(prev[0], prev[1]), c1 = mid(cur[0], cur[1]);
      const d0 = dist(prev[0], prev[1]), d1 = dist(cur[0], cur[1]);
      this.view.tx += c1.x - c0.x; this.view.ty += c1.y - c0.y;
      if (d0 > 0) this.zoomAt(c1.x, c1.y, d1 / d0, true);
    }
    this.redraw();
  }

  up(e) {
    if (e.pointerId === this.drawId) {
      this.drawId = null;
      if (this.live) {
        this.hold?.stop(); this.hold = null;
        const st = this.live;
        if (st.points.length) {
          st.t1 = Date.now(); this.hooks.commit({ op: 'add', kind: 'strokes', obj: st });
          // Auto mode: snap after lifting, if it is a shape.
          if (st.tool === 'pen' && !st.shape && this.ui.shapes === 'auto' && shapesState() === 'ready') {
            snapStroke(st.points, { headLen: 18 / this.view.s, mode: 'auto', minSize: 16 / this.view.s }).then((r) => { if (r) { applySnap(st, r); this.hooks.changed?.(); this.redraw(); } }).catch(() => {});
          }
        }
        this.live = null;
      } else if (this.erasing) {
        if (this.erasing.length) this.hooks.commit({ op: 'remove', kind: 'strokes', objs: this.erasing, applied: true });
        this.erasing = null;
      } else if (this.pinAt) {
        const [dx, dy, sx, sy] = this.pinAt; this.pinAt = null;
        const r = this.canvas.getBoundingClientRect();
        const pin = { x: dx, y: dy, color: this.ui.color, label: '', t: Date.now() };
        this.hooks.commit({ op: 'add', kind: 'pins', obj: pin });
        this.hooks.askLabel(r.left + sx, r.top + sy).then((label) => { if (label) { pin.label = label; this.redraw(); } });
      }
      this.redraw();
      // In the RiffPad iPad app (WKWebView) the screen sometimes kept the frame from before the Pencil
      // lifted, although the canvas held the stroke. Reading a pixel back makes WebKit flush the canvas.
      // Safari does not need it.
      if (window.webkit?.messageHandlers?.riffpadNative) {
        const flush = () => { try { this.ctx.getImageData(0, 0, 1, 1); } catch {} };
        requestAnimationFrame(flush); setTimeout(flush, 250);
      }
      return;
    }
    this.pointers.delete(e.pointerId);
  }

  eraseAt(x, y) {
    const [dx, dy] = this.toDoc(x, y), r = 14 / this.view.s;
    for (const st of [...this.draft.strokes]) {
      const pts = st.points;
      let hit = pts.length === 1 && Math.hypot(pts[0][0] - dx, pts[0][1] - dy) < r;
      for (let i = 1; i < pts.length && !hit; i++) if (distToSeg(dx, dy, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) < r + st.width) hit = true;
      if (hit) { this.draft.strokes.splice(this.draft.strokes.indexOf(st), 1); this.erasing.push(st); }
    }
    for (const p of [...this.draft.pins]) {
      if (Math.hypot(p.x - dx, p.y - dy) < r + 13 / this.view.s) { this.draft.pins.splice(this.draft.pins.indexOf(p), 1); this.hooks.commit({ op: 'remove', kind: 'pins', objs: [p], applied: true }); }
    }
    this.redraw();
  }

  zoomAt(x, y, f, noRedraw) {
    const v = this.view, s = Math.min(40, Math.max(0.05, v.s * f)); f = s / v.s;
    v.tx = x - (x - v.tx) * f; v.ty = y - (y - v.ty) * f; v.s = s;
    if (!noRedraw) this.redraw();
  }

  // Agent-driven view: zoom relative to fit, center as normalized doc coords.
  setView({ zoom, center, preset }) {
    if (preset === 'fit' || (!zoom && !center)) return this.fit();
    const fitS = Math.min(this.cw / this.docW, this.ch / this.docH) * 0.94;
    const s = zoom ? fitS * zoom : this.view.s;
    const [cx, cy] = center ? [center[0] * this.docW, center[1] * this.docH] : this.toDoc(this.cw / 2, this.ch / 2);
    this.view = { s, tx: this.cw / 2 - cx * s, ty: this.ch / 2 - cy * s };
    this.redraw();
  }

  // What the user sees right now (current pan/zoom), for the agent.
  async snapshot() {
    await this.ready;
    this.render(this.ctx, this.cw, this.ch, this.dpr, (x, y) => this.toScreen(x, y), this.view.s, true);
    const k = Math.min(1, 1600 / Math.max(this.canvas.width, this.canvas.height));
    const c = document.createElement('canvas'); c.width = Math.round(this.canvas.width * k); c.height = Math.round(this.canvas.height * k);
    const x = c.getContext('2d');
    // stageColor: set where the stage itself is see-through (the iPad app, see stage2d-native.js)
    x.fillStyle = this.stageColor || getComputedStyle(this.el).backgroundColor || '#f2f2f7'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(this.canvas, 0, 0, c.width, c.height);
    const [l, t] = this.toDoc(0, 0), [r, b] = this.toDoc(this.cw, this.ch);
    return { image: c.toDataURL('image/jpeg', 0.85), view: { kind: '2d', zoom: Math.round(this.view.s / (Math.min(this.cw / this.docW, this.ch / this.docH) * 0.94) * 100) / 100, visible: [l / this.docW, t / this.docH, r / this.docW, b / this.docH].map((v) => Math.round(v * 1000) / 1000) } };
  }

  async export() {
    await this.ready;
    const k = Math.min(1, MAX_EXPORT / Math.max(this.docW, this.docH));
    const w = Math.round(this.docW * k), h = Math.round(this.docH * k);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    this.render(cv.getContext('2d'), w, h, 1, (x, y) => [x * k, y * k], k, false);
    const W = this.docW, H = this.docH;
    const norm = (p) => [round(p[0] / W), round(p[1] / H)];
    return {
      image: cv.toDataURL('image/jpeg', 0.9),
      strokes: this.draft.strokes.map((s) => {
        const xs = s.points.map((p) => p[0] / W), ys = s.points.map((p) => p[1] / H);
        return { tool: s.tool, color: s.color, t0: s.t0, t1: s.t1, ...(s.shape ? { shape: shapeSummary(s.shape, (q) => norm([q.x, q.y]), (v, k) => round(v / (/height/i.test(k) ? H : W))) } : {}), points: s.points.map(norm), bbox: [round(Math.min(...xs)), round(Math.min(...ys)), round(Math.max(...xs)), round(Math.max(...ys))] };
      }),
      pins: this.draft.pins.map((p, i) => ({ n: i + 1, at: norm([p.x, p.y]), label: p.label, color: p.color, t: p.t })),
      view: { kind: '2d', width: W, height: H, coords: 'normalized 0..1, origin top-left' },
    };
  }

  destroy() {
    this.ro.disconnect();
    cancelAnimationFrame(this.raf);
    this.canvas.remove();
  }
}

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const round = (v) => Math.round(v * 10000) / 10000;
export { AGENT_COLOR };

// Replace a stroke's ink with the recognized shape (and arrowheads).
export function applySnap(stroke, r) {
  stroke.raw = stroke.points;
  stroke.points = r.paths[0];
  stroke.extra = r.paths.slice(1);
  stroke.shape = r.shape;
}
