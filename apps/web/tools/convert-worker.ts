// Worker thread for check-parts and convert-parts: Rust connector analysis and,
// when asked, the OpenCascade mesh of one STEP file per message.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parentPort } from "node:worker_threads";
import occtimportjs, { type Occt } from "occt-import-js";
import { encodeMesh, triangulate } from "../src/parts/convert";
import type { ConversionResult } from "../src/parts/pipeline";
import type { PartAnalysis, Vec3 } from "../src/parts/partFile";
import init, { analyze_step, core_version } from "../src/wasm/core/studiocraft_core.js";

export interface WorkerJob {
  id: string;
  bytes: Uint8Array;
  mesh: boolean;
  /** Also return the full analysis and the GLB files (convert-parts). */
  files?: boolean;
}

export interface AnalysisSummary {
  solids: number;
  boundsMin: Vec3;
  boundsMax: Vec3;
  kinds: Record<string, number>;
  ms: number;
}

export interface MeshSummary {
  triangles: number;
  lodTriangles: number;
  glbBytes: number;
  lodBytes: number;
  colors: number;
  bounds: { min: Vec3; max: Vec3 };
  triangulateMs: number;
  encodeMs: number;
}

export type WorkerResult =
  | { id: string; ok: true; analysis: AnalysisSummary; mesh: MeshSummary | null; result?: ConversionResult }
  | { id: string; ok: false; stage: "analysis" | "mesh"; error: string };

const require = createRequire(import.meta.url);
let core: Promise<unknown> | undefined;
let occt: Promise<Occt> | undefined;

parentPort!.on("message", async ({ id, bytes, mesh: wantMesh, files }: WorkerJob) => {
  let stage: "analysis" | "mesh" = "analysis";
  try {
    await (core ??= init({ module_or_path: readFileSync(new URL("../src/wasm/core/studiocraft_core_bg.wasm", import.meta.url)) }));
    const t0 = performance.now();
    const a = JSON.parse(analyze_step(bytes)) as PartAnalysis;
    const kinds: Record<string, number> = {};
    for (const c of a.connectors) kinds[c.kind] = (kinds[c.kind] ?? 0) + 1;
    const analysis: AnalysisSummary = { solids: a.solids, boundsMin: a.boundsMin, boundsMax: a.boundsMax, kinds, ms: performance.now() - t0 };
    let mesh: MeshSummary | null = null;
    let converted: ConversionResult["mesh"] = null;
    if (wantMesh) {
      stage = "mesh";
      const o = await (occt ??= occtimportjs({ wasmBinary: readFileSync(require.resolve("occt-import-js/dist/occt-import-js.wasm")) }));
      const t1 = performance.now();
      const groups = triangulate(o, bytes, id);
      const t2 = performance.now();
      const m = await encodeMesh(groups, id);
      converted = m;
      mesh = {
        triangles: m.triangles,
        lodTriangles: m.lodTriangles,
        glbBytes: m.glb.byteLength,
        lodBytes: m.lod.byteLength,
        colors: m.colors.length,
        bounds: { min: m.boundsMin, max: m.boundsMax },
        triangulateMs: t2 - t1,
        encodeMs: performance.now() - t2,
      };
    }
    if (files) {
      const result: ConversionResult = { analysis: a, mesh: converted, recognizer: core_version() };
      parentPort!.postMessage({ id, ok: true, analysis, mesh, result } satisfies WorkerResult, converted ? [converted.glb.buffer as ArrayBuffer, converted.lod.buffer as ArrayBuffer] : []);
    } else {
      parentPort!.postMessage({ id, ok: true, analysis, mesh } satisfies WorkerResult);
    }
  } catch (e) {
    parentPort!.postMessage({ id, ok: false, stage, error: e instanceof Error ? e.message : String(e) } satisfies WorkerResult);
  }
});
