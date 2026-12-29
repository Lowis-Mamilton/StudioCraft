// Worker-thread pool for the part tools: each worker converts one STEP file at
// a time and is replaced after a large file or a batch of jobs, the same policy
// as the admin's pool (src/admin/converter.ts).

import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { WorkerJob, WorkerResult } from "./convert-worker";

const RECYCLE_BYTES = 8 * 1024 * 1024;
const RECYCLE_JOBS = 25;

/** Half the logical cores, at most 4: OpenCascade can use 1–2 GB per large file. */
export const defaultJobs = () => Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));

/** Worker threads, each converting one file at a time, replaced like the admin's. */
export class Pool {
  private free: { worker: Worker | undefined; jobs: number }[];
  private waiting: ((slot: { worker: Worker | undefined; jobs: number }) => void)[] = [];
  private all: { worker: Worker | undefined; jobs: number }[];

  constructor(size: number) {
    this.all = Array.from({ length: size }, () => ({ worker: undefined, jobs: 0 }));
    this.free = [...this.all];
  }

  async run(job: WorkerJob): Promise<WorkerResult> {
    const slot = this.free.pop() ?? (await new Promise<(typeof this.all)[number]>((r) => this.waiting.push(r)));
    const size = job.bytes.byteLength;
    try {
      const worker = (slot.worker ??= new Worker(new URL("./convert-worker.boot.mjs", import.meta.url)));
      return await new Promise<WorkerResult>((resolve, reject) => {
        const onMessage = (m: WorkerResult) => {
          if (m.id !== job.id) return;
          worker.off("message", onMessage).off("error", onError);
          resolve(m);
        };
        const onError = (e: Error) => {
          worker.off("message", onMessage).off("error", onError);
          slot.worker = undefined;
          reject(e);
        };
        worker.on("message", onMessage).on("error", onError);
        worker.postMessage(job, [job.bytes.buffer as ArrayBuffer]);
      });
    } finally {
      slot.jobs += 1;
      if ((job.mesh && size > RECYCLE_BYTES) || slot.jobs >= RECYCLE_JOBS) this.retire(slot);
      const next = this.waiting.shift();
      if (next) next(slot);
      else this.free.push(slot);
    }
  }

  async close(): Promise<void> {
    for (const slot of this.all) this.retire(slot);
  }

  private retire(slot: { worker: Worker | undefined; jobs: number }): void {
    void slot.worker?.terminate();
    slot.worker = undefined;
    slot.jobs = 0;
  }
}

