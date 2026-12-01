// Bundle the Desert Ant Voz SDK for the browser into dist/voz/ (in-browser voice transcription).
// Like Shapes, the SDK is not ours to redistribute: the bundle is built from node_modules at
// install time and never committed. ONNX Runtime Web lands in its own chunk, loaded on first use.
// Run: npm run build:voz
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'voz');
export async function buildVoz({ quiet = false } = {}) {
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  await build({
    stdin: { contents: "export { Voz, DesertAnt } from '@desert-ant-labs/voz';", resolveDir: root, sourcefile: 'voz-entry.js' },
    bundle: true, splitting: true, format: 'esm', platform: 'browser', target: ['safari17', 'chrome113'],
    conditions: ['browser'], external: ['node:*'], entryNames: 'voz', chunkNames: 'chunk-[hash]',
    outdir: out, logLevel: quiet ? 'silent' : 'error', minify: true,
  });
  return out;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildVoz();
  console.log('built', path.relative(root, out) + '/', fs.readdirSync(out).join(' '));
}
