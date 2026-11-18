import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const resources = obj => {
  const result = new Set(); obj.traverse(o => {
    if (o.geometry) result.add(o.geometry);
    for (const m of o.material ? [].concat(o.material) : []) {
      result.add(m); for (const v of Object.values(m)) if (v?.isTexture) result.add(v);
    }
  }); return result;
};
export function disposeModel(obj, retained) {
  const keep = retained ? resources(retained) : new Set();
  for (const r of resources(obj)) if (!keep.has(r)) { r.disposeBoundsTree?.(); r.dispose?.(); }
}
export async function applyModelPatch(stage, patch) {
  if (patch.revision !== stage.modelRevision + 1) throw Error('Model update revision gap');
  const incoming = patch.src ? (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(patch.src)).scene : null;
  if (stage.destroyed) { if (incoming) disposeModel(incoming); return; }
  try {
    const nodes = new Map(); stage.model.traverse(o => { if (o.userData.riffpadNodeId) nodes.set(o.userData.riffpadNodeId, o); });
    const remove = patch.removeNodeIds.map(id => { const o = nodes.get(id); if (!o) throw Error('Missing model node: ' + id); return o; });
    const removed = new Set(); for (const o of remove) o.traverse(n => removed.add(n));
    const ids = new Set(); incoming?.traverse(o => {
      const id = o.userData.riffpadNodeId;
      if (id) { if (ids.has(id) || (nodes.has(id) && !removed.has(nodes.get(id)))) throw Error('Duplicate model node: ' + id); ids.add(id); }
      if (o.isMesh && !o.geometry.boundsTree) o.geometry.computeBoundsTree();
    });
    // Preparation above may fail; the visible scene changes only after it succeeds.
    for (const o of remove) o.removeFromParent();
    if (incoming) stage.model.add(incoming);
    for (const o of remove) disposeModel(o, stage.model);
    stage.modelRevision = patch.revision;
    stage.refreshModelBounds(); stage.dirty();
  } catch (e) { if (incoming) disposeModel(incoming, stage.model); throw e; }
}
