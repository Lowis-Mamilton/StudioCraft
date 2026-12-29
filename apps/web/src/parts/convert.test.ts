import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import occtimportjs, { type Occt } from "occt-import-js";
import { beforeAll, describe, expect, it } from "vitest";
import init, { analyze_step } from "../wasm/core/studiocraft_core.js";
import { convertStepMesh, gltfIO, groupByColor, MESH_PARAMS } from "./convert";

const require = createRequire(import.meta.url);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../../crates/core/tests/fixtures/${name}`, import.meta.url)));

let occt: Occt;

beforeAll(async () => {
  occt = await occtimportjs({ wasmBinary: readFileSync(require.resolve("occt-import-js/dist/occt-import-js.wasm")) });
  await init({ module_or_path: readFileSync(new URL("../wasm/core/studiocraft_core_bg.wasm", import.meta.url)) });
}, 60_000);

describe("convertStepMesh", () => {
  it("encodes full and LOD meshes that share the connector frame", async () => {
    const step = fixture("02-0007.step");
    const mesh = await convertStepMesh(occt, step, "02-0007");
    expect(mesh.triangles).toBeGreaterThan(100);
    expect(mesh.lodTriangles).toBeLessThanOrEqual(mesh.triangles);
    expect(mesh.lod.byteLength).toBeLessThan(mesh.glb.byteLength);
    expect(mesh.colors).toHaveLength(1);

    // Mesh bounds must match the B-rep bounds the Rust core reads (same frame, mm).
    const analysis = JSON.parse(analyze_step(step)) as { boundsMin: number[]; boundsMax: number[] };
    for (let k = 0; k < 3; k++) {
      expect(mesh.boundsMin[k]).toBeCloseTo(analysis.boundsMin[k]!, 1);
      expect(mesh.boundsMax[k]).toBeCloseTo(analysis.boundsMax[k]!, 1);
    }

    // The GLB reads back with the meshopt decoder.
    const io = await gltfIO();
    const doc = await io.readBinary(mesh.glb);
    expect(doc.getRoot().listMeshes()[0]!.listPrimitives()).toHaveLength(1);
    expect(doc.getRoot().getAsset().extras).toEqual({ units: "mm" });
  }, 60_000);

  it("keeps one primitive per colour in multi-colour assemblies", async () => {
    const step = fixture("11-7050.STEP");
    const groups = groupByColor(occt.ReadStepFile(step, MESH_PARAMS));
    expect(groups.length).toBeGreaterThanOrEqual(2);
    const mesh = await convertStepMesh(occt, step, "11-7050");
    expect(new Set(mesh.colors).size).toBe(mesh.colors.length);

    // Assembly components are placed: mesh bounds match the Rust assembly walk.
    const analysis = JSON.parse(analyze_step(step)) as { boundsMin: number[]; boundsMax: number[] };
    for (let k = 0; k < 3; k++) {
      expect(mesh.boundsMin[k]).toBeCloseTo(analysis.boundsMin[k]!, 0);
      expect(mesh.boundsMax[k]).toBeCloseTo(analysis.boundsMax[k]!, 0);
    }
  }, 60_000);
});
