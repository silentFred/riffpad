// Small, versioned GLB updates. IDs come from node.extras.riffpadNodeId.
// Patch scene roots use original model coordinates, never parent-local transforms.
export const MAX_PATCH_BYTES = 50 * 1024 * 1024;
const validId = s => typeof s === 'string' && /^[\w.:-]{1,160}$/.test(s);
export function glbNodes(bytes, patch = false) {
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) throw Error('Expected a valid GLB 2 file');
  const length = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== 0x4e4f534a || length > bytes.length - 20) throw Error('Missing GLB JSON chunk');
  const j = JSON.parse(bytes.subarray(20, 20 + length).toString('utf8').trim());
  if ([...(j.buffers || []), ...(j.images || [])].some(x => x.uri && !x.uri.startsWith('data:'))) throw Error('GLB must embed its buffers and textures');
  const roots = j.scenes?.[j.scene ?? 0]?.nodes;
  if (!Array.isArray(roots)) throw Error('GLB has no default scene');
  const result = new Map(), seen = new Set();
  function visit(index, parent = null) {
    if (seen.has(index) || !j.nodes?.[index]) throw Error('Invalid or shared GLB node hierarchy');
    seen.add(index); const n = j.nodes[index], id = n.extras?.riffpadNodeId;
    if (id !== undefined) {
      if (!validId(id) || result.has(id)) throw Error('Invalid or duplicate riffpadNodeId');
      result.set(id, { id, name: n.name || '', parent }); parent = id;
    }
    for (const child of n.children || []) visit(child, parent);
  }
  for (const index of roots) {
    if (patch && !validId(j.nodes?.[index]?.extras?.riffpadNodeId)) throw Error('Each patch scene root needs extras.riffpadNodeId');
    visit(index);
  }
  if (!result.size) throw Error('No stable node IDs: export nodes with extras.riffpadNodeId first');
  return result;
}
export function applyNodePatch(current, incoming, remove) {
  if (!Array.isArray(remove) || remove.length > 10000 || remove.some(x => !validId(x)) || new Set(remove).size !== remove.length) throw Error('removeNodeIds must contain unique stable node IDs');
  for (const id of remove) if (!current.has(id)) throw Error('Unknown node ID: ' + id);
  const removed = new Set(remove);
  for (const n of current.values()) {
    let parent = n.parent;
    while (parent) { if (removed.has(parent)) { removed.add(n.id); break; } parent = current.get(parent)?.parent; }
  }
  const next = new Map([...current].filter(([id]) => !removed.has(id)));
  for (const [id, n] of incoming) {
    if (next.has(id)) throw Error('Node ID already exists; remove it before replacing: ' + id);
    next.set(id, n);
  }
  return next;
}
