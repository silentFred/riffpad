// Large browser assets for shape snapping (Desert Ant Shapes + LiteRT.js),
// served by the hub from node_modules with cached brotli/gzip copies, and the
// shapes model proxied from Hugging Face once, then served from disk.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { STATE_DIR } from './config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(STATE_DIR, 'cache');
const MODELS = path.join(STATE_DIR, 'models');
const NM = path.join(ROOT, 'node_modules');
export const SHAPES_DIR = path.join(NM, '@desert-ant-labs', 'shapes', 'dist');
export const LITERT_WASM_DIR = path.join(NM, '@litertjs', 'core', 'wasm');
export const SHAPES_BUNDLE = path.join(ROOT, 'dist', 'shapes', 'shapes.js');
// The weights the installed Shapes SDK (6.x) runs: change the revision together with the package.
const SHAPES_REV = 'v2.2.0';
const HF = `https://huggingface.co/desert-ant-labs/shapes/resolve/${SHAPES_REV}/`;

// In-browser voice transcription (Desert Ant Voz + ONNX Runtime Web), both optional installs.
export const VOZ_DIR = path.join(NM, '@desert-ant-labs', 'voz', 'dist');
export const VOZ_BUNDLE_DIR = path.join(ROOT, 'dist', 'voz');
export const ORT_DIR = path.join(NM, 'onnxruntime-web', 'dist');
export const vozBrowserAvailable = () => fs.existsSync(path.join(VOZ_DIR, 'VozWeb.wasm')) && fs.existsSync(ORT_DIR);
let buildingVoz = null;
export function ensureVozBundle() {
  if (fs.existsSync(path.join(VOZ_BUNDLE_DIR, 'voz.js'))) return Promise.resolve(true);
  buildingVoz ||= import('../scripts/build-voz.mjs').then((m) => m.buildVoz({ quiet: true })).then(() => true)
    .catch((e) => { console.error('riffpad: voz bundle failed:', e.message); buildingVoz = null; return false; });
  return buildingVoz;
}

export const shapesAvailable = () => fs.existsSync(path.join(SHAPES_DIR, 'ShapesWeb.wasm'));

// Build the browser bundle if it is missing (first run after npm install).
let building = null;
export function ensureShapesBundle() {
  if (fs.existsSync(SHAPES_BUNDLE)) return Promise.resolve(true);
  building ||= import('../scripts/build-shapes.mjs').then((m) => m.buildShapes({ quiet: true })).then(() => true)
    .catch((e) => { console.error('riffpad: shapes bundle failed:', e.message); building = null; return false; });
  return building;
}

// Compressed copies, made once in the background per file version.
const compressing = new Map();
function cachedVariant(file, enc) {
  const st = fs.statSync(file);
  const key = crypto.createHash('sha1').update(`${file}:${st.size}:${st.mtimeMs}`).digest('hex').slice(0, 16);
  const out = path.join(CACHE, `${key}.${enc}`);
  if (fs.existsSync(out)) return out;
  if (!compressing.has(out)) {
    fs.mkdirSync(CACHE, { recursive: true });
    const z = enc === 'br'
      ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 7, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: st.size } })
      : zlib.createGzip({ level: 6 });
    compressing.set(out, pipeline(fs.createReadStream(file), z, fs.createWriteStream(out + '.tmp'))
      .then(() => fs.renameSync(out + '.tmp', out)).catch(() => {}).finally(() => compressing.delete(out)));
  }
  return null;
}
export function warmCompression(files) {
  for (const f of files) if (fs.existsSync(f)) { cachedVariant(f, 'br'); cachedVariant(f, 'gzip'); }
}

export function serveCompressed(req, res, file, type) {
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  const ae = String(req.headers['accept-encoding'] || '');
  let src = file, enc = null;
  for (const e of ['br', 'gzip']) {
    if (!ae.includes(e)) continue;
    const v = cachedVariant(file, e);
    if (v) { src = v; enc = e; break; }
  }
  const headers = { 'content-type': type, 'content-length': fs.statSync(src).size, 'cache-control': 'public, max-age=604800', vary: 'accept-encoding' };
  if (enc) headers['content-encoding'] = enc;
  res.writeHead(200, headers);
  fs.createReadStream(src).pipe(res);
}

// Model files: download from the pinned Hugging Face revision on first use.
const fetching = new Map();
export async function modelFile(name) {
  // The SDK asks for `litert-int8/shapes.tflite`: one folder deep at most, and no segment may start with a dot.
  if (!/^[\w-][\w.-]*(\/[\w-][\w.-]*)?$/.test(name)) throw Object.assign(new Error('bad name'), { status: 404 });
  const dest = path.join(MODELS, `shapes-${SHAPES_REV}`, name);   // per revision: an older model must never reach a newer SDK
  if (fs.existsSync(dest)) return dest;
  if (!fetching.has(dest)) {
    fetching.set(dest, (async () => {
      const r = await fetch(HF + name);
      if (!r.ok) throw Object.assign(new Error(`model file ${name}: ${r.status}`), { status: r.status === 404 ? 404 : 502 });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest + '.tmp', Buffer.from(await r.arrayBuffer()));
      fs.renameSync(dest + '.tmp', dest);
      return dest;
    })().finally(() => fetching.delete(dest)));
  }
  return fetching.get(dest);
}
