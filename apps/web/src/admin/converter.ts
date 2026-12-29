// Main-thread side of the conversion worker: one worker, one job at a time
// (OpenCascade needs a lot of memory per conversion).

import type { ConvertRequest, ConvertResponse } from "./convertWorker";

type Success = Extract<ConvertResponse, { ok: true }>;

export class Converter {
  private worker: Worker | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  private ensureWorker(): Worker {
    this.worker ??= new Worker(new URL("./convertWorker.ts", import.meta.url), { type: "module" });
    return this.worker;
  }

  /** Converts one STEP file; jobs run in the order they were requested. */
  convert(id: string, bytes: Uint8Array): Promise<Success> {
    const job = this.queue.then(
      () =>
        new Promise<Success>((resolve, reject) => {
          const worker = this.ensureWorker();
          const onMessage = (event: MessageEvent<ConvertResponse>) => {
            if (event.data.id !== id) return;
            worker.removeEventListener("message", onMessage);
            if (event.data.ok) resolve(event.data);
            else reject(new Error(event.data.error));
          };
          worker.addEventListener("message", onMessage);
          const request: ConvertRequest = { id, bytes };
          worker.postMessage(request, [bytes.buffer]);
        }),
    );
    this.queue = job.catch(() => undefined);
    return job;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = undefined;
  }
}
