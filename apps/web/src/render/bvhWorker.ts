// The path tracer's BVH worker hook: builds the BVH of the merged scene in a
// Web Worker so a large model does not freeze the page. Falls back to the
// main thread when workers are unavailable.

import type * as THREE from "three";
import { type BVHOptions, MeshBVH, type SerializedBVH } from "three-mesh-bvh";
import type { BvhRequest } from "./bvh.worker";

type Reply = { progress: number } | { serialized: SerializedBVH } | { error: string };

export class BvhWorker {
  private worker: Worker | null = null;

  generate(geometry: THREE.BufferGeometry, options: BVHOptions = {}): Promise<MeshBVH> {
    const { onProgress, ...rest } = options;
    let worker: Worker;
    try {
      worker = this.worker ??= new Worker(new URL("./bvh.worker.ts", import.meta.url), { type: "module" });
    } catch {
      return Promise.resolve(new MeshBVH(geometry, options));
    }
    // Copies, so the geometry stays usable while the worker builds.
    const position = (geometry.getAttribute("position").array as Float32Array).slice();
    const index = geometry.index ? (geometry.index.array as Uint32Array | Uint16Array).slice() : null;
    const request: BvhRequest = { index, position, options: plain(rest) };
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if ("progress" in data) onProgress?.(data.progress);
        else if ("error" in data) reject(new Error(`BVH build failed: ${data.error}`));
        else {
          onProgress?.(1);
          resolve(MeshBVH.deserialize(data.serialized, geometry, { setIndex: false }));
        }
      };
      worker.onerror = (e) => reject(new Error(`BVH worker: ${e.message}`));
      worker.postMessage(request, [position.buffer, ...(index ? [index.buffer] : [])]);
    });
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
  }
}

/** Options without functions (they cannot be posted to a worker). */
function plain(options: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(options).filter(([, v]) => typeof v !== "function"));
}
