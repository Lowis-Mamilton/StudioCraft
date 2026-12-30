// Turns one conversion result into a part file and the mesh files to write.
// Shared by the parts admin (browser) and tools/convert-parts (Node), so both
// write identical parts.

import type { PartSource } from "./catalog";
import type { ConvertedMesh } from "./convert";
import { mergePartFile, type PartAnalysis, type PartFile, type Pipeline } from "./partFile";

export interface ConversionResult {
  analysis: PartAnalysis;
  /** Null when only the connectors were redone: the previous meshes are kept. */
  mesh: ConvertedMesh | null;
  recognizer: string;
}

export interface AssembledPart {
  part: PartFile;
  /** Mesh files to write next to the part file (none when meshes are kept). */
  files: { name: string; data: Uint8Array }[];
}

/** An up-to-date part whose store product or name changed in the catalog, or null when it already matches. */
export function relabel(source: PartSource, part: PartFile): PartFile | null {
  return part.productCode === source.productCode && part.name === source.name ? null : { ...part, productCode: source.productCode, name: source.name };
}

export function assemblePart(
  source: PartSource,
  step: { sha256: string; bytes: number },
  previous: PartFile | undefined,
  result: ConversionResult,
  pipeline: Pipeline,
): AssembledPart {
  const kept = result.mesh ? undefined : previous;
  if (!result.mesh && !kept) throw new Error(`${source.id}: no previous meshes to keep`);
  const mesh = result.mesh
    ? { glb: `${source.id}.glb`, lod: `${source.id}.lod.glb`, triangles: result.mesh.triangles, lodTriangles: result.mesh.lodTriangles, colors: result.mesh.colors }
    : kept!.mesh;
  const part = mergePartFile(previous, {
    id: source.id,
    productCode: source.productCode,
    name: source.name,
    source: { file: source.stepFile, sha256: step.sha256, bytes: step.bytes },
    analysis: result.analysis,
    mesh,
    meshBounds: result.mesh ? { min: result.mesh.boundsMin, max: result.mesh.boundsMax } : kept!.bounds,
    recognizer: result.recognizer,
    pipeline,
  });
  const files = result.mesh
    ? [
        { name: mesh.glb, data: result.mesh.glb },
        { name: mesh.lod, data: result.mesh.lod },
      ]
    : [];
  return { part, files };
}
