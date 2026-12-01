// Shape snapping with the Desert Ant Shapes SDK ("Rough sketch. Perfect shape.").
// The SDK, its WebAssembly and the model are served by the hub; loading starts
// on first use. Shapes by Desert Ant Labs, under its source-available license.
import { configureDesertAnt } from './desertant.js';
let loading = null;
let ready = false;
const listeners = new Set();
export const shapesState = () => (ready ? 'ready' : loading ? 'loading' : 'idle');
export const onShapesState = (fn) => listeners.add(fn);
const emit = (extra) => listeners.forEach((fn) => fn(shapesState(), extra));

export function loadShapes() {
  if (!loading) {
    loading = (async () => {
      const m = await import('/vendor/shapes/shapes.js');
      configureDesertAnt(m.DesertAnt);
      const s = await m.Shapes.load({
        modelBaseUrl: '/vendor/da-model/shapes/', litertWasmDir: '/vendor/litert/', accelerator: 'wasm',
        onProgress: (f) => emit({ progress: f }),
      });
      ready = true; emit();
      return { s, arrowheads: m.arrowheads };
    })();
    loading.catch((e) => { loading = null; ready = false; emit({ error: e }); });
    emit();
  }
  return loading;
}

// Kinds drawn as open lines. Shapes 6 added check, bracket and zigzag (and cross and plus, which take
// two strokes, so a single stroke never returns them).
const OPEN = new Set(['line', 'curve', 'arrow', 'check', 'bracket', 'zigzag', 'cross', 'plus']);
// Auto mode leaves out 'curve' (nearly any wavy line is one) and 'scribble'.
const AUTO_KINDS = ['line', 'arrow', 'rectangle', 'ellipse', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'heart', 'cloud'];
const HOLD_KINDS = ['line', 'curve', ...AUTO_KINDS.slice(1), 'check', 'bracket', 'zigzag'];

// pts: [[x, y, pressure], ...] in any 2D space. Returns { shape, paths } in the
// same space, or null when the stroke is not a shape (or the SDK is not ready).
export async function snapStroke(pts, { headLen = 18, mode = 'hold', minSize = 16 } = {}) {
  if (pts.length < 3) return null;
  // Never snap taps and tiny marks (a 5 px tap once came back as an arrow).
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < minSize) return null;
  const { s, arrowheads } = await loadShapes();
  const shape = await s.recognize(pts.map(([x, y]) => ({ x, y })), { kinds: mode === 'auto' ? AUTO_KINDS : HOLD_KINDS });
  if (!shape?.outline?.length) return null;
  const line = (pts) => pts.map((q) => [q.x, q.y, 0.5]);
  // A shape with several strokes (cross, plus) comes with its own paths; any other is its outline.
  const paths = shape.paths?.length > 1 ? shape.paths.map(line) : [line(shape.outline)];
  if (!OPEN.has(shape.kind)) paths[0].push(paths[0][0]);
  const heads = shape.kind === 'arrow' ? arrowheads(shape, headLen).map(line) : [];
  return { shape, paths: [...paths, ...heads] };
}

// Shape geometry for the agent, without the outline: points mapped with fn,
// lengths scaled with len.
export function shapeSummary(shape, fn, len = (v) => v) {
  const out = { kind: shape.kind };
  for (const [k, v] of Object.entries(shape)) {
    if (k === 'kind' || k === 'outline' || k === 'paths' || k === 'hull') continue;
    if (v && typeof v === 'object' && 'x' in v) out[k] = fn(v);
    else if (Array.isArray(v)) out[k] = v.map(fn);
    else if (typeof v === 'number' && /radius|semi|width|height|amplitude/i.test(k)) out[k] = len(v, k);
    else out[k] = v;
  }
  return out;
}

// Hold-to-snap helper: call move() on every pointer move and stop() on lift.
// fire() runs after the pen stays within `slop` px for `ms`.
export function holdDetector(fire, { ms = 550, slop = 4 } = {}) {
  let t = 0, ax = 0, ay = 0;
  return {
    start(x, y) { ax = x; ay = y; clearTimeout(t); t = setTimeout(fire, ms); },
    move(x, y) { if (Math.hypot(x - ax, y - ay) > slop) { ax = x; ay = y; clearTimeout(t); t = setTimeout(fire, ms); } },
    stop() { clearTimeout(t); },
  };
}
