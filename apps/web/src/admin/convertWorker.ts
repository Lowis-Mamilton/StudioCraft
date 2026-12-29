/// <reference lib="webworker" />
// Converts one STEP file per message: OpenCascade mesh + Rust connector analysis.
// Runs off the main thread because a large assembly can take several seconds.

import occtimportjs, { type Occt } from "occt-import-js";
import occtWasmUrl from "occt-import-js/dist/occt-import-js.wasm?url";
import { type ConvertedMesh, convertStepMesh } from "../parts/convert";
import type { PartAnalysis } from "../parts/partFile";
import initCore, { analyze_step, core_version } from "../wasm/core/studiocraft_core.js";

export interface ConvertRequest {
  id: string;
  bytes: Uint8Array;
}

export type ConvertResponse =
  | { id: string; ok: true; analysis: PartAnalysis; mesh: ConvertedMesh; recognizer: string }
  | { id: string; ok: false; error: string };

let ready: Promise<Occt> | undefined;

function setup(): Promise<Occt> {
  ready ??= Promise.all([occtimportjs({ locateFile: () => occtWasmUrl }), initCore()]).then(([occt]) => occt);
  return ready;
}

self.onmessage = async (event: MessageEvent<ConvertRequest>) => {
  const { id, bytes } = event.data;
  try {
    const occt = await setup();
    const analysis = JSON.parse(analyze_step(bytes)) as PartAnalysis;
    const mesh = await convertStepMesh(occt, bytes, id);
    const response: ConvertResponse = { id, ok: true, analysis, mesh, recognizer: core_version() };
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(response, [mesh.glb.buffer, mesh.lod.buffer]);
  } catch (err) {
    const response: ConvertResponse = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(response);
  }
};
