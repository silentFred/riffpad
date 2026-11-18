// Run every test in this folder, one at a time (they share test port 7431).
// npm test            -> all tests
// npm test -- delivery navigation   -> only those
// Browser tests use the Playwright dev dependency; run `npm run test:browsers` once.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const helpers = new Set(['run.mjs', 'call.mjs', 'smoke.mjs']); // not tests
const wanted = process.argv.slice(2);
const tests = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && !helpers.has(f))
  .filter((f) => !wanted.length || wanted.includes(f.replace(/\.mjs$/, ''))).sort();
let failed = 0;
for (const t of tests) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(dir, t)], { encoding: 'utf8', timeout: 300000 });
  const ok = r.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${t.padEnd(28)} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (!ok) console.log((r.stdout + r.stderr).split('\n').filter((l) => !/^\s+at /.test(l)).slice(-12).join('\n'));
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
