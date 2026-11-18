#!/usr/bin/env node
// glb-riff: fast review edits on a GLB from riffpad feedback, as small patches.
//
//   node tools/glb-riff.mjs info   <model.glb>
//   node tools/glb-riff.mjs nodes  <model.glb> [--query text] [--near x,y,z] [--limit 20]     find parts by name or place
//   node tools/glb-riff.mjs objects <model.glb> --node <id> [--select 1,3] [--out selection.json]
//        lists the separate objects inside one node (4 stools in one part), or selects some of them
//   node tools/glb-riff.mjs pick   <model.glb> --feedback <id> [--stroke N | --pin N] [--out selection.json]
//   node tools/glb-riff.mjs pick   <model.glb> --box x0,y0,z0,x1,y1,z1      every triangle in a box, across all nodes
//   node tools/glb-riff.mjs edit   <model.glb> --selection selection.json --op <op> [--whole-node] [--dir <workdir>]
//        ops: recolor:#rrggbb   remove   move:dx,dy,dz   scale:factor   copy:dx,dy,dz [--count N]
//   pick --grow connected  widens the selection to the whole connected object(s), back faces included:
//   use it before copy, move, scale or remove of one object inside a node that holds several.
//
// pick turns a mark into geometry: a closed stroke selects the triangles you can see inside
// the loop from the feedback camera; an open stroke or a pin selects the connected surface
// patch under it. edit splits each touched node into "rest" (same node ID) and "selected"
// (a new ID), applies the op to the selected part, and writes:
//   <dir>/patch-<n>.glb   the changed nodes only, for riffpad_update_model
//   <dir>/current.glb     the whole model with the change, the base for the next round
//   <dir>/changes.jsonl   one line per edit, for whoever applies approved changes to the source
// It prints the exact riffpad_update_model arguments. Coordinates are the GLB's own (y up).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { NodeIO, Document } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { copyToDocument, prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const [cmd, file, ...rest] = process.argv.slice(2);
// --name value and --name=value both work (use the = form for values that start with a minus sign).
const arg = (name, dflt) => { const eq = rest.find((r) => r.startsWith(`--${name}=`)); if (eq) return eq.slice(name.length + 3); const i = rest.indexOf('--' + name); return i < 0 ? dflt : (rest[i + 1]?.startsWith('--') || rest[i + 1] === undefined ? true : rest[i + 1]); };
const die = (m) => { console.error('glb-riff: ' + m); process.exit(1); };
if (!['info', 'nodes', 'objects', 'pick', 'edit'].includes(cmd) || !file) die('usage: glb-riff.mjs info|pick|edit <model.glb> …  (see the header of this file)');

await MeshoptDecoder.ready; await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(file), root = doc.getRoot();
const idOf = (n) => n.getExtras()?.riffpadNodeId;
const meshNodes = root.listNodes().filter((n) => idOf(n) && n.getMesh());
const instanced = (n) => !!n.getExtension('EXT_mesh_gpu_instancing');

// World-space triangles of a node: Float32Array of 9 numbers per triangle, plus the index triples.
function trianglesOf(n) {
  const prim = n.getMesh().listPrimitives()[0], pos = prim.getAttribute('POSITION'), idx = prim.getIndices();
  const m = new THREE.Matrix4().fromArray(n.getWorldMatrix()), v = new THREE.Vector3(), el = [];
  const count = idx ? idx.getCount() : pos.getCount(), out = new Float32Array(count * 3), ids = new Uint32Array(count);
  const world = new Float32Array(pos.getCount() * 3);
  for (let i = 0; i < pos.getCount(); i++) { pos.getElement(i, el); v.set(el[0], el[1], el[2]).applyMatrix4(m); world.set([v.x, v.y, v.z], i * 3); }
  for (let i = 0; i < count; i++) { const k = idx ? idx.getScalar(i) : i; ids[i] = k; out.set(world.subarray(k * 3, k * 3 + 3), i * 3); }
  return { tri: out, ids, prim };
}

if (cmd === 'info') {
  let tris = 0; for (const n of meshNodes) { const p = n.getMesh().listPrimitives()[0]; tris += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3; }
  console.log(JSON.stringify({ file, nodes: root.listNodes().length, meshNodes: meshNodes.length, triangles: tris, materials: root.listMaterials().length, instancedNodes: meshNodes.filter(instanced).length }));
  process.exit(0);
}

const r2 = (x) => +x.toFixed(2);
const boxOf = (tri, tris) => { const b = new THREE.Box3(), v = new THREE.Vector3(); for (const t of tris) for (let k = 0; k < 3; k++) b.expandByPoint(v.fromArray(tri, t * 9 + k * 3)); return b; };
if (cmd === 'nodes') {
  const q = String(arg('query', '')).toLowerCase(), near = arg('near') ? new THREE.Vector3(...String(arg('near')).split(',').map(Number)) : null;
  const rows = [];
  for (const n of meshNodes) {
    const mat = n.getMesh().listPrimitives()[0].getMaterial(), text = `${idOf(n)} ${n.getName()} ${mat?.getName() || ''}`.toLowerCase();
    if (q && !q.split(/\s+/).every((w) => text.includes(w))) continue;
    const { tri } = trianglesOf(n), b = boxOf(tri, Array.from({ length: tri.length / 9 }, (_, i) => i));
    rows.push({ id: idOf(n), name: n.getName(), material: mat?.getName() || null, triangles: tri.length / 9, instanced: instanced(n), min: b.min.toArray().map(r2), max: b.max.toArray().map(r2), dist: near ? r2(b.distanceToPoint(near)) : undefined });
  }
  if (near) rows.sort((a, b) => a.dist - b.dist);
  console.log(JSON.stringify(rows.slice(0, Number(arg('limit', 20))), null, 0).replaceAll('},{', '},\n{'));
  process.exit(0);
}
if (cmd === 'objects') {
  const n = meshNodes.find((x) => idOf(x) === arg('node')); if (!n) die('--node <id> not found');
  const { tri } = trianglesOf(n), T = tri.length / 9, key = (i) => `${tri[i].toFixed(3)},${tri[i + 1].toFixed(3)},${tri[i + 2].toFixed(3)}`, v2t = new Map();
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) { const kk = key(t * 9 + k * 3); if (!v2t.has(kk)) v2t.set(kk, []); v2t.get(kk).push(t); }
  const comp = new Int32Array(T).fill(-1), comps = [];
  for (let s0 = 0; s0 < T; s0++) { if (comp[s0] >= 0) continue; const id = comps.length, list = [s0], q = [s0]; comp[s0] = id; while (q.length) { const t = q.pop(); for (let k = 0; k < 3; k++) for (const u of v2t.get(key(t * 9 + k * 3))) if (comp[u] < 0) { comp[u] = id; list.push(u); q.push(u); } } comps.push(list); }
  // Shells that touch or overlap (seat, legs, cushion) belong to one object.
  const boxes = comps.map((c) => boxOf(tri, c).expandByScalar(Number(arg('gap', 0.03)))), parent = comps.map((_, i) => i), find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < comps.length; i++) for (let j = i + 1; j < comps.length; j++) if (boxes[i].intersectsBox(boxes[j])) parent[find(i)] = find(j);
  const groups = new Map(); comps.forEach((c, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(...c); });
  const objects = [...groups.values()].map((tris) => ({ tris, box: boxOf(tri, tris) })).sort((a, b) => a.box.min.x - b.box.min.x || a.box.min.z - b.box.min.z);
  if (arg('select')) {
    const pickIdx = String(arg('select')).split(',').map(Number), tris = pickIdx.flatMap((i) => objects[i - 1]?.tris || die(`no object ${i}`));
    const out = arg('out', 'selection.json'); fs.writeFileSync(out, JSON.stringify({ feedback: null, mode: 'objects', nodes: { [idOf(n)]: tris } }));
    console.log(JSON.stringify({ selection: out, node: idOf(n), objects: pickIdx, triangles: tris.length }));
  } else console.log(JSON.stringify({ node: idOf(n), name: n.getName(), objects: objects.map((o, i) => ({ n: i + 1, triangles: o.tris.length, centre: o.box.getCenter(new THREE.Vector3()).toArray().map(r2), size: o.box.getSize(new THREE.Vector3()).toArray().map(r2) })) }, null, 0).replaceAll('},{', '},\n{'));
  process.exit(0);
}

// ---------------------------------------------------------------- pick
if (cmd === 'pick' && arg('box')) {
  // Everything inside a box, across all nodes: one whole object when the model is batched by material.
  const v = String(arg('box')).split(',').map(Number); if (v.length !== 6 || v.some(Number.isNaN)) die('--box needs x0,y0,z0,x1,y1,z1');
  const lo = [Math.min(v[0], v[3]), Math.min(v[1], v[4]), Math.min(v[2], v[5])], hi = [Math.max(v[0], v[3]), Math.max(v[1], v[4]), Math.max(v[2], v[5])];
  const selection = { feedback: null, mode: 'box', nodes: {} }, rows = [];
  for (const n of meshNodes) {
    if (instanced(n)) continue;
    const { tri } = trianglesOf(n), tris = [];
    for (let t = 0; t < tri.length; t += 9) { let inside = true; for (let k = 0; k < 3 && inside; k++) { const c = (tri[t + k] + tri[t + 3 + k] + tri[t + 6 + k]) / 3; if (c < lo[k] || c > hi[k]) inside = false; } if (inside) tris.push(t / 9); }
    if (!tris.length) continue;
    selection.nodes[idOf(n)] = tris; const b = boxOf(tri, tris);
    rows.push({ id: idOf(n), name: n.getName(), material: n.getMesh().listPrimitives()[0].getMaterial()?.getName() || null, selected: tris.length, of: tri.length / 9, min: b.min.toArray().map(r2), max: b.max.toArray().map(r2) });
  }
  const out = arg('out', 'selection.json'); fs.writeFileSync(out, JSON.stringify(selection));
  console.log(JSON.stringify({ mode: 'box', selection: out, triangles: rows.reduce((a, x) => a + x.selected, 0), nodes: rows.sort((a, b) => b.selected - a.selected) }, null, 0).replaceAll('},{', '},\n{'));
  process.exit(0);
}
if (cmd === 'pick') {
  const home = process.env.RIFFPAD_HOME || path.join(os.homedir(), '.riffpad');
  const fb = arg('feedback-file') ? JSON.parse(fs.readFileSync(arg('feedback-file'), 'utf8'))
    : JSON.parse(fs.readFileSync(path.join(home, 'state.json'), 'utf8')).feedback.find((f) => f.id === arg('feedback'));
  if (!fb?.camera) die('feedback not found, or it is not from a 3D item (no camera)');
  const cam = new THREE.PerspectiveCamera(fb.camera.fov, fb.camera.aspect, 0.01, 1e5);
  cam.up.set(...fb.camera.up); cam.position.set(...fb.camera.position); cam.lookAt(new THREE.Vector3(...fb.camera.target)); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  const vp = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), e = vp.elements;
  // Project to NDC x, y and view depth w (w <= 0 is behind the camera).
  const proj = (x, y, z) => { const w = e[3] * x + e[7] * y + e[11] * z + e[15]; return [(e[0] * x + e[4] * y + e[8] * z + e[12]) / w, (e[1] * x + e[5] * y + e[9] * z + e[13]) / w, w]; };

  const pinN = arg('pin'), strokeN = Number(arg('stroke', 1));
  const pts3 = pinN ? [fb.pins[Number(pinN) - 1]?.position] : fb.strokes[strokeN - 1]?.points3d;
  if (!pts3?.[0]) die(pinN ? `no pin ${pinN}` : `no stroke ${strokeN} (the Send has ${fb.strokes.length} strokes, ${fb.pins.length} pins)`);
  const loop = pts3.map((p) => proj(...p));
  const shape = fb.strokes[strokeN - 1]?.shape?.kind;
  const first = loop[0], last = loop.at(-1), xs = loop.map((p) => p[0]), ys = loop.map((p) => p[1]);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const size = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  const closed = !pinN && loop.length > 6 && (['ellipse', 'rectangle', 'triangle', 'diamond', 'pentagon', 'hexagon', 'star', 'heart', 'cloud'].includes(shape) || Math.hypot(first[0] - last[0], first[1] - last[1]) < size * 0.3);
  const inside = (x, y) => { let c = false; for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) { const [xi, yi] = loop[i], [xj, yj] = loop[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; } return c; };

  const selection = { feedback: fb.id || null, mode: closed ? 'loop' : 'surface', nodes: {} };
  if (closed) {
    // z-buffer over the loop's screen box: a triangle is selected if its centre is inside the loop and visible.
    const N = 768, zb = new Float32Array(N * N).fill(Infinity), sx = (x) => ((x - box.x0) / (box.x1 - box.x0)) * (N - 1), sy = (y) => ((y - box.y0) / (box.y1 - box.y0)) * (N - 1);
    const cands = [];
    for (const n of meshNodes) {
      const { tri } = trianglesOf(n);
      for (let t = 0; t < tri.length; t += 9) {
        const a = proj(tri[t], tri[t + 1], tri[t + 2]), b = proj(tri[t + 3], tri[t + 4], tri[t + 5]), c = proj(tri[t + 6], tri[t + 7], tri[t + 8]);
        if (a[2] <= 0 || b[2] <= 0 || c[2] <= 0) continue;
        if (Math.max(a[0], b[0], c[0]) < box.x0 || Math.min(a[0], b[0], c[0]) > box.x1 || Math.max(a[1], b[1], c[1]) < box.y0 || Math.min(a[1], b[1], c[1]) > box.y1) continue;
        // rasterise depth
        const ax = sx(a[0]), ay = sy(a[1]), bx = sx(b[0]), by = sy(b[1]), cx = sx(c[0]), cy = sy(c[1]);
        const minx = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxx = Math.min(N - 1, Math.ceil(Math.max(ax, bx, cx))), miny = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxy = Math.min(N - 1, Math.ceil(Math.max(ay, by, cy)));
        const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if (Math.abs(den) > 1e-12) for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) {
          const u = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / den, v = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / den, w = 1 - u - v;
          if (u < -0.01 || v < -0.01 || w < -0.01) continue;
          const d = u * a[2] + v * b[2] + w * c[2]; if (d < zb[y * N + x]) zb[y * N + x] = d;
        }
        const mx = (a[0] + b[0] + c[0]) / 3, my = (a[1] + b[1] + c[1]) / 3;
        if (inside(mx, my)) cands.push([n, t / 9, mx, my, (a[2] + b[2] + c[2]) / 3]);
      }
    }
    for (const [n, t, mx, my, d] of cands) {
      const x = Math.round(sx(mx)), y = Math.round(sy(my)); if (x < 0 || y < 0 || x >= N || y >= N) continue;
      if (d <= zb[y * N + x] * 1.004 + 0.02) (selection.nodes[idOf(n)] ||= []).push(t);
    }
  } else {
    // Open stroke or pin: the triangles nearest the marked points, grown over connected coplanar-ish neighbours.
    const P = pts3.map((p) => new THREE.Vector3(...p)), tol = Number(arg('radius', 0)) || Math.max(0.03, size * 2);
    let best = null;
    for (const n of meshNodes) {
      const { tri } = trianglesOf(n); const hits = new Set(); let near = Infinity;
      const T = new THREE.Triangle(), q = new THREE.Vector3();
      for (let t = 0; t < tri.length; t += 9) {
        T.a.fromArray(tri, t); T.b.fromArray(tri, t + 3); T.c.fromArray(tri, t + 6);
        for (const p of P) { T.closestPointToPoint(p, q); const d = q.distanceTo(p); if (d < near) near = d; if (d < 0.02) { hits.add(t / 9); break; } }
      }
      if (hits.size && (!best || hits.size > best.hits.size)) best = { n, hits, near, tri };
    }
    if (best) {
      // grow over triangles that share a vertex and face a similar way (one wall, one cushion, one panel)
      const { tri, hits, n } = best, key = (i) => `${tri[i].toFixed(3)},${tri[i + 1].toFixed(3)},${tri[i + 2].toFixed(3)}`, v2t = new Map(), normal = (t) => new THREE.Triangle(new THREE.Vector3().fromArray(tri, t * 9), new THREE.Vector3().fromArray(tri, t * 9 + 3), new THREE.Vector3().fromArray(tri, t * 9 + 6)).getNormal(new THREE.Vector3());
      for (let t = 0; t < tri.length / 9; t++) for (let k = 0; k < 3; k++) { const kk = key(t * 9 + k * 3); if (!v2t.has(kk)) v2t.set(kk, []); v2t.get(kk).push(t); }
      const seedN = normal([...hits][0]), sel = new Set(hits), queue = [...hits], grow = arg('grow', 'surface');
      while (queue.length && grow !== 'none') { const t = queue.pop(); for (let k = 0; k < 3; k++) for (const u of v2t.get(key(t * 9 + k * 3))) if (!sel.has(u) && (grow === 'connected' || Math.abs(normal(u).dot(seedN)) > 0.94)) { sel.add(u); queue.push(u); } }
      selection.nodes[idOf(n)] = [...sel];
    }
  }
  if (closed && arg('grow') === 'connected') {
    for (const [id, tris] of Object.entries(selection.nodes)) {
      const n = meshNodes.find((x) => idOf(x) === id), { tri } = trianglesOf(n), key = (i) => `${tri[i].toFixed(3)},${tri[i + 1].toFixed(3)},${tri[i + 2].toFixed(3)}`, v2t = new Map();
      for (let t = 0; t < tri.length / 9; t++) for (let k = 0; k < 3; k++) { const kk = key(t * 9 + k * 3); if (!v2t.has(kk)) v2t.set(kk, []); v2t.get(kk).push(t); }
      const selSet = new Set(tris), queue = [...tris];
      while (queue.length) { const t = queue.pop(); for (let k = 0; k < 3; k++) for (const u of v2t.get(key(t * 9 + k * 3))) if (!selSet.has(u)) { selSet.add(u); queue.push(u); } }
      selection.nodes[id] = [...selSet];
    }
  }
  const summary = Object.entries(selection.nodes).map(([id, tris]) => {
    const n = meshNodes.find((x) => idOf(x) === id), { tri } = trianglesOf(n), b = new THREE.Box3(), v = new THREE.Vector3();
    for (const t of tris) for (let k = 0; k < 3; k++) b.expandByPoint(v.fromArray(tri, t * 9 + k * 3));
    const mat = n.getMesh().listPrimitives()[0].getMaterial();
    return { id, name: n.getName(), material: mat?.getName() || null, color: mat?.getBaseColorFactor().slice(0, 3).map((x) => +x.toFixed(2)), textured: !!mat?.getBaseColorTexture(), selected: tris.length, of: tri.length / 9, instanced: instanced(n),
      box: { min: b.min.toArray().map((x) => +x.toFixed(2)), max: b.max.toArray().map((x) => +x.toFixed(2)) } };
  }).sort((a, b) => b.selected - a.selected);
  const out = arg('out', 'selection.json'); fs.writeFileSync(out, JSON.stringify(selection));
  console.log(JSON.stringify({ mode: selection.mode, selection: out, triangles: summary.reduce((s, x) => s + x.selected, 0), nodes: summary }, null, 1));
  if (!summary.length) console.log('Nothing selected. Try --stroke/--pin with another number, or --radius <metres> for open strokes.');
  process.exit(0);
}

// ---------------------------------------------------------------- edit
const sel = JSON.parse(fs.readFileSync(arg('selection', 'selection.json'), 'utf8'));
const op = String(arg('op', '')), [opName, opArg] = op.split(/:(.*)/s);
if (!['recolor', 'remove', 'move', 'scale', 'copy'].includes(opName)) die('--op must be recolor:#rrggbb, remove, move:dx,dy,dz, scale:factor or copy:dx,dy,dz');
const only = arg('nodes') ? new Set(String(arg('nodes')).split(',')) : null;
const dir = arg('dir', path.dirname(path.resolve(file))); fs.mkdirSync(dir, { recursive: true });
const whole = !!arg('whole-node');
const n0 = fs.readdirSync(dir).filter((f) => /^patch-\d+\.glb$/.test(f)).length + 1;
const buffer = root.listBuffers()[0];
const changedNodes = [], removeIds = [], log = []; let touched = 0;

for (const [id, trisSel] of Object.entries(sel.nodes)) {
  if (only && !only.has(id)) continue;
  const node = meshNodes.find((x) => idOf(x) === id); if (!node) die(`node ${id} is not in ${file} (pick again on the current model)`);
  if (node.listChildren().length) die(`node ${id} has child nodes; editing it is not supported`);
  const { prim, ids } = trianglesOf(node), total = ids.length / 3, all = whole || trisSel.length === total;
  if (!all && instanced(node)) die(`node ${id} is instanced; use --whole-node`);
  const world = new THREE.Matrix4().fromArray(node.getWorldMatrix());
  // Build the selected part as its own node (or reuse the node when the whole node is selected).
  const partPrim = (keepSelected) => {
    const pick = new Set(trisSel), out = [];
    for (let t = 0; t < total; t++) if (pick.has(t) === keepSelected) out.push(ids[t * 3], ids[t * 3 + 1], ids[t * 3 + 2]);
    const used = [...new Set(out)], map = new Map(used.map((v, i) => [v, i])), q = prim.clone();
    for (const sem of prim.listSemantics()) {
      const a = prim.getAttribute(sem), s = a.getElementSize(), src = a.getArray(), arr = new src.constructor(used.length * s);
      used.forEach((v, i) => { for (let k = 0; k < s; k++) arr[i * s + k] = src[v * s + k]; });
      q.setAttribute(sem, a.clone().setArray(arr).setBuffer(buffer));
    }
    q.setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(out.map((i) => map.get(i)))).setBuffer(buffer));
    return q;
  };
  if (opName === 'copy') {
    // New nodes with the selected triangles, each one step further along the offset. The original stays.
    const d = String(opArg).split(',').map(Number), count = Math.max(1, Math.min(50, Number(arg('count', 1)) || 1));
    if (d.length !== 3 || d.some(Number.isNaN)) die('copy needs dx,dy,dz in model units (the step between copies)');
    if (instanced(node)) die(`node ${id} is instanced; copy is not supported on it`);
    const mesh = doc.createMesh((node.getMesh().getName() || id) + ' (copy)').addPrimitive(all ? prim.clone() : partPrim(true));
    for (let k = 1; k <= count; k++) {
      const copy = doc.createNode((node.getName() || id) + ` (copy ${k})`).setMesh(mesh).setExtras({ riffpadNodeId: `${id}.copy${n0}-${k}` })
        .setMatrix(new THREE.Matrix4().makeTranslation(d[0] * k, d[1] * k, d[2] * k).multiply(world).toArray());
      root.listScenes()[0].addChild(copy); changedNodes.push(copy);
    }
    log.push({ node: id, name: node.getName?.() ?? id, op, count, triangles: all ? total : trisSel.length, of: total, newNodes: Array.from({ length: count }, (_, k) => `${id}.copy${n0}-${k + 1}`) });
    touched++; continue;
  }
  let target = node, restNode = null;
  if (!all) {
    const selMesh = doc.createMesh(node.getMesh().getName() + ' (riff)').addPrimitive(partPrim(true));
    target = doc.createNode((node.getName() || id) + ' (riff)').setMesh(selMesh).setMatrix(world.toArray()).setExtras({ riffpadNodeId: `${id}.riff${n0}` });
    root.listScenes()[0].addChild(target);
    node.setMesh(doc.createMesh(node.getMesh().getName()).setExtras(node.getMesh().getExtras()).addPrimitive(partPrim(false)));
    restNode = node;
  }
  const tprim = target.getMesh().listPrimitives()[0];
  if (opName === 'recolor') {
    if (!/^#[0-9a-f]{6}$/i.test(opArg || '')) die('recolor needs #rrggbb');
    const c = new THREE.Color(opArg).convertSRGBToLinear(), m = (tprim.getMaterial() || doc.createMaterial('riff')).clone().setName(`riff ${opArg}`);
    m.setBaseColorFactor([c.r, c.g, c.b, 1]);
    if (!arg('keep-texture')) m.setBaseColorTexture(null);
    if (all && target === node) { const mesh = node.getMesh().clone(); mesh.listPrimitives()[0].setMaterial(m); node.setMesh(mesh); } else tprim.setMaterial(m);
  } else if (opName === 'move' || opName === 'scale') {
    const box = new THREE.Box3(), v = new THREE.Vector3(), pos = tprim.getAttribute('POSITION'), el = [];
    for (let i = 0; i < pos.getCount(); i++) { pos.getElement(i, el); box.expandByPoint(v.set(el[0], el[1], el[2]).applyMatrix4(world)); }
    const c = box.getCenter(new THREE.Vector3()); let t;
    if (opName === 'move') { const d = String(opArg).split(',').map(Number); if (d.length !== 3 || d.some(Number.isNaN)) die('move needs dx,dy,dz in model units'); t = new THREE.Matrix4().makeTranslation(...d); }
    else { const f = Number(opArg); if (!(f > 0)) die('scale needs a positive factor'); t = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(new THREE.Matrix4().makeScale(f, f, f)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z)); }
    const parent = target.getParentNode?.(); if (parent) die(`node ${id} has a parent node; move/scale needs --whole-node on a root node`);
    target.setMatrix(t.multiply(world).toArray());
  }
  removeIds.push(id); touched++;
  if (opName === 'remove') { if (all) { node.dispose(); } else { target.dispose(); changedNodes.push(restNode); } }
  else { changedNodes.push(target); if (restNode) changedNodes.push(restNode); }
  log.push({ node: id, name: node.getName?.() ?? id, op, triangles: all ? total : trisSel.length, of: total, newNode: all ? null : `${id}.riff${n0}` });
}
if (!touched) die('the selection matched no nodes');
await doc.transform(prune());

// Patch: the changed nodes as scene roots with their world transforms.
const patchPath = path.join(dir, `patch-${n0}.glb`);
if (changedNodes.length) {
  const patch = new Document(); patch.createBuffer(); const scene = patch.createScene('riff patch');
  const map = copyToDocument(patch, doc, changedNodes);
  for (const n of changedNodes) scene.addChild(map.get(n).setMatrix(n.getWorldMatrix()));
  const pb = patch.getRoot().listBuffers()[0]; for (const a of patch.getRoot().listAccessors()) a.setBuffer(pb);
  for (const b of patch.getRoot().listBuffers()) if (b !== pb) b.dispose();
  if (root.listExtensionsUsed().some((e) => e.extensionName === 'KHR_mesh_quantization')) patch.createExtension(KHRMeshQuantization).setRequired(true);
  patch.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  await io.write(patchPath, patch);
}
const currentPath = path.join(dir, 'current.glb');
for (const a of root.listAccessors()) a.setBuffer(buffer);
// The extension decides the format: keep .glb on the temporary name, or it is written as .gltf with loose files.
const tmpPath = path.join(dir, `.current-${process.pid}.glb`); await io.write(tmpPath, doc); fs.renameSync(tmpPath, currentPath);
fs.appendFileSync(path.join(dir, 'changes.jsonl'), JSON.stringify({ at: new Date().toISOString(), feedback: sel.feedback, op, edits: log, patch: changedNodes.length ? path.basename(patchPath) : null }) + '\n');
console.log(JSON.stringify({ ok: true, edits: log, current: currentPath,
  riffpad_update_model: { ...(changedNodes.length ? { path: patchPath } : {}), remove_node_ids: removeIds },
  patchBytes: changedNodes.length ? fs.statSync(patchPath).size : 0 }, null, 1));
