// Bundle the Desert Ant Shapes SDK (and LiteRT.js) for the browser into dist/.
// The SDK is not ours to redistribute, so the bundle is built from node_modules
// at install time and never committed. Run: npm run build:shapes
import { build } from 'esbuild';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'shapes');
export async function buildShapes({ quiet = false } = {}) {
  fs.mkdirSync(out, { recursive: true });
  await build({
    stdin: { contents: "export { Shapes, arrowheads, DesertAnt } from '@desert-ant-labs/shapes';", resolveDir: root, sourcefile: 'shapes-entry.js' },
    bundle: true, format: 'esm', platform: 'browser', target: ['safari16', 'chrome110'],
    conditions: ['browser'], external: ['node:*', 'onnxruntime-web', 'onnxruntime-web/*'],
    outfile: path.join(out, 'shapes.js'), logLevel: quiet ? 'silent' : 'warning', minify: true,
  });
  return out;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildShapes();
  console.log('built', path.relative(root, out) + '/shapes.js');
}
