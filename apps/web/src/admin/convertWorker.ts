/// <reference lib="webworker" />
// Converts one STEP file per message: Rust connector analysis, plus the
// OpenCascade mesh unless only the connectors need redoing. Runs off the main
// thread because a large file can take minutes; the admin runs several.

import occtimportjs, { type Occt } from "occt-import-js";
import occtWasmUrl from "occt-import-js/dist/occt-import-js.wasm?url";
import { type ConvertedMesh, convertStepMesh } from "../parts/convert";
import type { PartAnalysis } from "../parts/partFile";
import initCore, { analyze_step, core_version } from "../wasm/core/studiocraft_core.js";

export interface ConvertRequest {
  id: string;
  bytes: Uint8Array;
  /** False: connectors only (the existing meshes are kept). */
  mesh: boolean;
}

export type ConvertResponse =
  | { id: string; ok: true; analysis: PartAnalysis; mesh: ConvertedMesh | null; recognizer: string }
  | { id: string; ok: false; error: string };

let core: Promise<unknown> | undefined;
let occt: Promise<Occt> | undefined;

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = async (event: MessageEvent<ConvertRequest>) => {
  const { id, bytes, mesh: wantMesh } = event.data;
  try {
    await (core ??= initCore());
    const analysis = JSON.parse(analyze_step(bytes)) as PartAnalysis;
    const mesh = wantMesh ? await convertStepMesh(await (occt ??= occtimportjs({ locateFile: () => occtWasmUrl })), bytes, id) : null;
    const response: ConvertResponse = { id, ok: true, analysis, mesh, recognizer: core_version() };
    scope.postMessage(response, mesh ? [mesh.glb.buffer, mesh.lod.buffer] : []);
  } catch (err) {
    const response: ConvertResponse = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
    scope.postMessage(response);
  }
};
