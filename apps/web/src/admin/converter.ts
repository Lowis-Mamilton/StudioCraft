// Main-thread side of the conversion workers: a small pool, so several STEP
// files convert at once. OpenCascade's WASM heap only grows, so a worker is
// replaced after a large file or a batch of jobs.

import type { ConvertRequest, ConvertResponse } from "./convertWorker";

export type ConvertSuccess = Extract<ConvertResponse, { ok: true }>;

/** Replace a worker after meshing a STEP file larger than this. */
const RECYCLE_BYTES = 8 * 1024 * 1024;
/** Replace a worker after this many jobs. */
const RECYCLE_JOBS = 25;

/** Half the logical cores, at most 4: each OpenCascade worker can use 1–2 GB on large files. */
export function defaultPoolSize(): number {
  const cores = typeof navigator === "undefined" ? 2 : navigator.hardwareConcurrency || 2;
  return Math.max(1, Math.min(4, Math.floor(cores / 2)));
}

interface Slot {
  worker: Worker | undefined;
  jobs: number;
}

export class Converter {
  private readonly free: Slot[];
  private readonly waiting: ((slot: Slot) => void)[] = [];
  private readonly all: Slot[];

  constructor(readonly size = defaultPoolSize()) {
    this.all = Array.from({ length: size }, () => ({ worker: undefined, jobs: 0 }));
    this.free = [...this.all];
  }

  /** Converts one STEP file on the next free worker; `mesh: false` recognizes connectors only. */
  async convert(id: string, bytes: Uint8Array, mesh = true): Promise<ConvertSuccess> {
    const slot = await this.acquire();
    const size = bytes.byteLength;
    try {
      return await this.run(slot, { id, bytes, mesh });
    } finally {
      slot.jobs += 1;
      if ((mesh && size > RECYCLE_BYTES) || slot.jobs >= RECYCLE_JOBS) this.retire(slot);
      this.release(slot);
    }
  }

  dispose(): void {
    for (const slot of this.all) this.retire(slot);
  }

  private acquire(): Promise<Slot> {
    const slot = this.free.pop();
    return slot ? Promise.resolve(slot) : new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(slot: Slot): void {
    const next = this.waiting.shift();
    if (next) next(slot);
    else this.free.push(slot);
  }

  private retire(slot: Slot): void {
    slot.worker?.terminate();
    slot.worker = undefined;
    slot.jobs = 0;
  }

  private run(slot: Slot, request: ConvertRequest): Promise<ConvertSuccess> {
    const worker = (slot.worker ??= new Worker(new URL("./convertWorker.ts", import.meta.url), { type: "module" }));
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
      };
      const onMessage = (event: MessageEvent<ConvertResponse>) => {
        if (event.data.id !== request.id) return;
        cleanup();
        if (event.data.ok) resolve(event.data);
        else reject(new Error(event.data.error));
      };
      // A worker that crashes (out of memory) is replaced on the next job.
      const onError = (event: ErrorEvent) => {
        cleanup();
        this.retire(slot);
        reject(new Error(event.message || "conversion worker crashed"));
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage(request, [request.bytes.buffer]);
    });
  }
}
