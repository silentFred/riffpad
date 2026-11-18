// Canvas drawing helpers shared by the 2D and 3D stages.
export const AGENT_COLOR = '#5856d6';
export const COLORS = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#007aff', '#af52de', '#000000', '#ffffff'];

// Width factor from Pencil pressure. Mouse reports 0.5 while pressed.
export const pressureWidth = (p) => 0.3 + 1.1 * (p ?? 0.5);

// Draw one freehand stroke. pts are already in screen space: [x, y, pressure].
export function drawStrokeScreen(ctx, pts, color, width, tool) {
  if (!pts.length) return;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = color; ctx.fillStyle = color;
  if (tool === 'shape') {
    // Snapped shapes: exact polyline, constant width, no smoothing.
    ctx.lineWidth = width * pressureWidth(0.5);
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke(); ctx.restore(); return;
  }
  if (tool === 'marker') {
    // One path at constant width so overlaps do not darken.
    ctx.globalAlpha = 0.38; ctx.lineWidth = width * 2.6;
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    if (pts.length === 1) ctx.lineTo(pts[0][0] + 0.1, pts[0][1]);
    ctx.stroke(); ctx.restore(); return;
  }
  if (pts.length < 3) {
    const [x, y, p] = pts[pts.length - 1];
    ctx.beginPath(); ctx.arc(x, y, (width * pressureWidth(p)) / 2, 0, Math.PI * 2); ctx.fill();
    if (pts.length === 2) { ctx.lineWidth = width * pressureWidth(p); ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(x, y); ctx.stroke(); }
    ctx.restore(); return;
  }
  // Quadratic smoothing through midpoints, width per segment from pressure.
  let mx = pts[0][0], my = pts[0][1];
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y, p] = pts[i];
    const nx = (x + pts[i + 1][0]) / 2, ny = (y + pts[i + 1][1]) / 2;
    ctx.lineWidth = width * pressureWidth(p);
    ctx.beginPath(); ctx.moveTo(mx, my); ctx.quadraticCurveTo(x, y, nx, ny); ctx.stroke();
    mx = nx; my = ny;
  }
  const last = pts[pts.length - 1];
  ctx.lineWidth = width * pressureWidth(last[2]);
  ctx.beginPath(); ctx.moveTo(mx, my); ctx.lineTo(last[0], last[1]); ctx.stroke();
  ctx.restore();
}

export function drawPin(ctx, x, y, n, label, color, scale = 1) {
  const r = 13 * scale;
  ctx.save();
  ctx.font = `600 ${13 * scale}px -apple-system, system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = color; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * scale;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.fillText(String(n), x, y + 0.5);
  if (label) labelBox(ctx, x + r + 6 * scale, y, label, color, scale);
  ctx.restore();
}

export function labelBox(ctx, x, y, text, color, scale = 1) {
  ctx.save();
  ctx.font = `500 ${14 * scale}px -apple-system, system-ui, sans-serif`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  const w = ctx.measureText(text).width + 12 * scale, h = 22 * scale;
  ctx.fillStyle = 'rgba(255,255,255,.93)'; ctx.strokeStyle = color; ctx.lineWidth = 1.5 * scale;
  roundRect(ctx, x, y - h / 2, w, h, 6 * scale); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#111'; ctx.fillText(text, x + 6 * scale, y + 0.5);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Agent marks in normalized image coords. map(nx, ny) -> [sx, sy]; W = doc width in screen px.
export function drawMarks2D(ctx, marks, map, W, scale = 1) {
  let pinN = 0;
  for (const m of marks || []) {
    const c = m.color || AGENT_COLOR;
    const lw = (m.width || 3) * scale;
    ctx.save();
    ctx.strokeStyle = c; ctx.fillStyle = c; ctx.lineWidth = lw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (m.type === 'arrow' && m.from && m.to) {
      const [x1, y1] = map(...m.from), [x2, y2] = map(...m.to);
      const a = Math.atan2(y2 - y1, x2 - x1), hl = Math.max(12 * scale, lw * 4);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - hl * Math.cos(a - 0.45), y2 - hl * Math.sin(a - 0.45));
      ctx.lineTo(x2 - hl * Math.cos(a + 0.45), y2 - hl * Math.sin(a + 0.45));
      ctx.closePath(); ctx.fill();
      if (m.label) labelBox(ctx, x1 + (x1 <= x2 ? -8 : 8) * scale - (x1 <= x2 ? measure(ctx, m.label, scale) : 0), y1, m.label, c, scale);
    } else if (m.type === 'circle' && m.center) {
      const [x, y] = map(...m.center); const r = (m.radius || 0.05) * W;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
      if (m.label) labelBox(ctx, x + r * 0.75 + 6 * scale, y - r * 0.75, m.label, c, scale);
    } else if (m.type === 'rect' && m.x != null) {
      const [x, y] = map(m.x, m.y), [x2, y2] = map(m.x + (m.w || 0), m.y + (m.h || 0));
      ctx.strokeRect(x, y, x2 - x, y2 - y);
      if (m.label) labelBox(ctx, x, y - 14 * scale, m.label, c, scale);
    } else if (m.type === 'text' && (m.at || m.x != null)) {
      const [x, y] = m.at ? map(...m.at) : map(m.x, m.y);
      labelBox(ctx, x, y, m.text || m.label || '', c, scale * (m.size || 1));
    } else if (m.type === 'path' && m.points?.length) {
      const pts = m.points.map((p) => [...map(p[0], p[1]), 0.5]);
      drawStrokeScreen(ctx, pts, c, lw / pressureWidth(0.5), 'pen');
    } else if (m.type === 'pin' && m.at) {
      const [x, y] = map(...m.at); drawPin(ctx, x, y, m.n ?? ++pinN, m.label, c, scale);
    }
    ctx.restore();
  }
}
function measure(ctx, text, scale) {
  ctx.save(); ctx.font = `500 ${14 * scale}px -apple-system, system-ui, sans-serif`;
  const w = ctx.measureText(text).width + 12 * scale; ctx.restore(); return w;
}

// Distance from point to segment, for the eraser.
export function distToSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
