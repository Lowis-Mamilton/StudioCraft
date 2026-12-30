/// <reference lib="webworker" />
// Builds the path tracer's BVH off the main thread (see bvhWorker.ts).

import { BufferAttribute, BufferGeometry } from "three";
import { MeshBVH } from "three-mesh-bvh";

export interface BvhRequest {
  index: Uint32Array | Uint16Array | null;
  position: Float32Array;
  options: Record<string, unknown>;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = ({ data }: MessageEvent<BvhRequest>) => {
  const { index, position, options } = data;
  try {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(position, 3));
    if (index) geometry.setIndex(new BufferAttribute(index, 1));
    let last = 0;
    const bvh = new MeshBVH(geometry, {
      ...options,
      onProgress: (progress: number) => {
        const now = performance.now();
        if (now - last > 50) {
          last = now;
          scope.postMessage({ progress });
        }
      },
    });
    const serialized = MeshBVH.serialize(bvh, { cloneBuffers: false });
    const transfer: ArrayBufferLike[] = [...serialized.roots];
    if (serialized.index) transfer.push(serialized.index.buffer);
    if (serialized.indirectBuffer) transfer.push(serialized.indirectBuffer.buffer);
    scope.postMessage({ serialized }, transfer.filter((b): b is ArrayBuffer => b instanceof ArrayBuffer));
  } catch (e) {
    scope.postMessage({ error: e instanceof Error ? e.message : String(e) });
  }
};
