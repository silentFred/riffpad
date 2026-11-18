// Example: turn a loop the user drew on a 3D model into the faces it encloses,
// then recolour them and write a new PLY. Used for "colour this foot red".
//
// usage: node docs/examples/paint-loop.mjs <in.ply> <out.ply> <feedback-id> [stroke-index=0] [hex=#ff3b30]
// Run from the riffpad folder (it uses riffpad's three.js). Reads ~/.riffpad/state.json.
//
// Method: project the stroke's points3d through the feedback camera to get a
// screen-space polygon; seed with faces whose centroid is inside it and that
// are visible from the camera (raycast hits them first); flood-fill to
// connected faces that are also inside, so the far side of a leg is included
// but other parts behind the loop are not. Writes a non-indexed PLY with
// per-vertex colours (one colour per face). Adapt the loader for GLB/STL.
import fs from 'node:fs';
import os from 'node:os';
import * as THREE from 'three';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

const [plyIn, plyOut, fbId, strokeIdx = '0', hex = '#ff3b30'] = process.argv.slice(2);
if (!fbId) { console.error('usage: paint-loop.mjs <in.ply> <out.ply> <feedback-id> [stroke-index] [hex]'); process.exit(64); }
const st = JSON.parse(fs.readFileSync(`${process.env.RIFFPAD_HOME || os.homedir() + '/.riffpad'}/state.json`, 'utf8'));
const f = st.feedback.find((x) => x.id === fbId);
if (!f?.camera) throw new Error('feedback not found or not a 3D item');
const buf = fs.readFileSync(plyIn);
let geo = new PLYLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
if (geo.index) geo = geo.toNonIndexed(); // one vertex triple per face
const pos = geo.attributes.position;
const col = geo.attributes.color || new THREE.Float32BufferAttribute(new Float32Array(pos.count * 3).fill(0.75), 3);
const n = pos.count / 3;

// Camera from the feedback, in the model's own coordinates.
const cam = new THREE.PerspectiveCamera(f.camera.fov, f.camera.aspect, 0.01, 1e6);
cam.up.set(...f.camera.up); cam.position.set(...f.camera.position);
cam.lookAt(new THREE.Vector3(...f.camera.target)); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
const proj = (v) => { const p = v.clone().project(cam); return [p.x, p.y]; };
const loop = f.strokes[Number(strokeIdx)].points3d.map((p) => proj(new THREE.Vector3(...p)));
const inside = ([x, y]) => {
  let c = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i], [xj, yj] = loop[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};

const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
mesh.updateMatrixWorld();
const rc = new THREE.Raycaster();
const V = (i) => new THREE.Vector3().fromBufferAttribute(pos, i);
const key = (v) => v.toArray().map((x) => x.toFixed(4)).join(',');
const cent = [], fv = [], v2f = new Map();
for (let i = 0; i < n; i++) {
  const a = V(3 * i), b = V(3 * i + 1), c = V(3 * i + 2);
  cent.push(a.clone().add(b).add(c).divideScalar(3));
  fv.push([a, b, c].map(key));
  for (const k of fv[i]) { if (!v2f.has(k)) v2f.set(k, []); v2f.get(k).push(i); }
}
const inLoop = cent.map((c) => inside(proj(c)));
const seeds = [];
for (let i = 0; i < n; i++) {
  if (!inLoop[i]) continue;
  rc.set(cam.position, cent[i].clone().sub(cam.position).normalize());
  if (rc.intersectObject(mesh)[0]?.faceIndex === i) seeds.push(i);
}
const hit = new Set(seeds), q = [...seeds];
while (q.length) { const i = q.pop(); for (const k of fv[i]) for (const j of v2f.get(k)) if (!hit.has(j) && inLoop[j]) { hit.add(j); q.push(j); } }

const rgb = new THREE.Color(hex);
const box = new THREE.Box3();
for (const i of hit) for (let j = 0; j < 3; j++) { col.setXYZ(3 * i + j, rgb.r, rgb.g, rgb.b); box.expandByPoint(V(3 * i + j)); }

const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${n * 3}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nelement face ${n}\nproperty list uchar int vertex_indices\nend_header\n`;
const out = Buffer.alloc(header.length + n * 3 * 15 + n * 13);
out.write(header); let o = header.length;
for (let i = 0; i < n * 3; i++) {
  out.writeFloatLE(pos.getX(i), o); out.writeFloatLE(pos.getY(i), o + 4); out.writeFloatLE(pos.getZ(i), o + 8);
  out.writeUInt8(Math.round(col.getX(i) * 255), o + 12); out.writeUInt8(Math.round(col.getY(i) * 255), o + 13); out.writeUInt8(Math.round(col.getZ(i) * 255), o + 14);
  o += 15;
}
for (let i = 0; i < n; i++) { out.writeUInt8(3, o); out.writeInt32LE(3 * i, o + 1); out.writeInt32LE(3 * i + 1, o + 5); out.writeInt32LE(3 * i + 2, o + 9); o += 13; }
fs.writeFileSync(plyOut, out);
console.log(JSON.stringify({ faces: n, insideLoop: inLoop.filter(Boolean).length, visibleSeeds: seeds.length, painted: hit.size, box: { min: box.min.toArray(), max: box.max.toArray() } }));
