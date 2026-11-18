// Shrink large GLBs before they go to the iPad: meshopt-compressed geometry
// (EXT_meshopt_compression), decoded on the tablet by three.js. Node IDs,
// names and extras are kept. Positions are quantized (about 1/16000 of each
// mesh's size), which is far below what the Pencil can point at.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

export const MIN_COMPRESS_BYTES = 4 * 1024 * 1024;
let io = null;
async function getIO() {
  if (!io) {
    await MeshoptEncoder.ready; await MeshoptDecoder.ready;
    io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
  }
  return io;
}

// Returns the bytes to send: compressed when that helps, otherwise the input.
export async function compressGlb(bytes) {
  if (process.env.RIFFPAD_NO_COMPRESS || bytes.length < MIN_COMPRESS_BYTES) return { bytes, compressed: false };
  try {
    const io = await getIO();
    const doc = await io.readBinary(new Uint8Array(bytes));
    const used = doc.getRoot().listExtensionsUsed().map((e) => e.extensionName);
    if (used.includes('EXT_meshopt_compression') || used.includes('KHR_draco_mesh_compression')) return { bytes, compressed: false };
    await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    const out = Buffer.from(await io.writeBinary(doc));
    return out.length < bytes.length * 0.9 ? { bytes: out, compressed: true, before: bytes.length } : { bytes, compressed: false };
  } catch {
    return { bytes, compressed: false }; // never block a push on compression
  }
}
