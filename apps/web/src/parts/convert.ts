// STEP -> GLB part meshes. Runs in the admin page's worker and in Node tests.
//
// occt-import-js triangulates the STEP B-rep and reports a colour per face.
// Triangles are grouped by colour into one glTF primitive per colour, then
// written as meshopt-compressed GLB: a full mesh and a simplified LOD for
// phones and distant parts. Units stay millimetres, in the STEP frame, so the
// mesh lines up with the connectors the Rust core recognizes.

import { Document, Logger, WebIO } from "@gltf-transform/core";
import { EXTMeshoptCompression, KHRMeshQuantization } from "@gltf-transform/extensions";
import { meshopt, simplify, weld } from "@gltf-transform/functions";
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import type { Occt, OcctReadParams, OcctResult, Rgb } from "occt-import-js";
import { onlyColor, orientShells, paintOf } from "./repair";

/** Tessellation: chord error 0.1% of the part's bounding box, 0.5 rad angle. */
export const MESH_PARAMS: OcctReadParams = {
  linearUnit: "millimeter",
  linearDeflectionType: "bounding_box_ratio",
  linearDeflection: 0.001,
  angularDeflection: 0.5,
};

/**
 * Second try for files where OpenCascade leaves faces out: on some surface
 * models the size-relative tolerance is too coarse for the small faces.
 */
export const RETRY_PARAMS: OcctReadParams = { ...MESH_PARAMS, linearDeflectionType: "absolute_value", linearDeflection: 0.1 };
/** Share of faces without triangles from which a second try is worth the time. */
const RETRY_SHARE = 0.01;

/** Share of vertices the LOD mesh keeps (stops earlier if error would exceed LOD_ERROR). */
export const LOD_RATIO = 0.25;
/** LOD error limit as a fraction of the mesh radius. */
export const LOD_ERROR = 0.002;

/**
 * Bump when the GLB output changes (tessellation, LOD, materials, encoding):
 * part files record it, and the admin re-meshes parts made by an older version.
 */
export const MESH_VERSION = 3;

/** Parts with up to this many bodies keep them apart, so each body can be painted (PartEdits.paint). */
const MAX_PAINTABLE_BODIES = 40;

/** Used for faces that carry no colour in the STEP file. */
export const DEFAULT_COLOR: Rgb = [0.7, 0.7, 0.7];

export interface ColorGroup {
  /** sRGB, 0..1. */
  color: Rgb;
  /** Number of the body, when a part has several that can be painted. */
  body?: number;
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
}

export interface ConvertedMesh {
  glb: Uint8Array;
  lod: Uint8Array;
  triangles: number;
  lodTriangles: number;
  /** Distinct colours as #rrggbb, in primitive order. */
  colors: string[];
  boundsMin: [number, number, number];
  boundsMax: [number, number, number];
}

/** What a colour group is called in the GLB and in PartEdits.paint: "#rrggbb", or "#rrggbb/<body>". */
export const groupKey = (g: Pick<ColorGroup, "color" | "body">) => colorKey(g.color) + (g.body === undefined ? "" : `/${g.body}`);

export function colorKey(c: Rgb): string {
  const hex = (v: number) =>
    Math.round(Math.min(1, Math.max(0, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${hex(c[0])}${hex(c[1])}${hex(c[2])}`;
}

const linearToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
/** OpenCascade reports colours in linear RGB; STEP files and part files use sRGB. */
const fromOcct = (c: Rgb): Rgb => [linearToSrgb(c[0]), linearToSrgb(c[1]), linearToSrgb(c[2])];

/**
 * Splits triangulated meshes into one indexed triangle list per distinct
 * colour (and per body, for parts with a few bodies). `fallback` (sRGB) is for faces without one; `paint` overrides a body.
 */
export function groupByColor(result: OcctResult, fallback: Rgb = DEFAULT_COLOR, paint?: (mesh: OcctResult["meshes"][number]) => Rgb | undefined): ColorGroup[] {
  interface Builder {
    color: Rgb;
    body?: number;
    positions: number[];
    normals: number[];
    indices: number[];
  }
  const builders = new Map<string, Builder>();
  const bodies = result.meshes.filter((m) => m.index.array.length > 0).length;
  const split = bodies > 1 && bodies <= MAX_PAINTABLE_BODIES;
  let count = 0;

  for (const mesh of result.meshes) {
    const body = split && mesh.index.array.length > 0 ? ++count : undefined;
    const pos = mesh.attributes.position.array;
    const nrm = mesh.attributes.normal?.array;
    const idx = mesh.index.array;
    const triangleCount = idx.length / 3;
    // Vertex remap per (mesh, colour): mesh vertex index -> group vertex index.
    const remaps = new Map<string, Int32Array>();
    const painted = paint?.(mesh);

    const faces = mesh.brep_faces.length > 0 ? mesh.brep_faces : [{ first: 0, last: triangleCount - 1, color: null }];
    for (const face of faces) {
      const reported = face.color ?? mesh.color;
      const color = painted ?? (reported ? fromOcct(reported) : fallback);
      const key = groupKey({ color, body });
      let b = builders.get(key);
      if (!b) {
        b = { color, body, positions: [], normals: [], indices: [] };
        builders.set(key, b);
      }
      let remap = remaps.get(key);
      if (!remap) {
        remap = new Int32Array(pos.length / 3).fill(-1);
        remaps.set(key, remap);
      }
      for (let t = face.first; t <= face.last && t < triangleCount; t++) {
        for (let k = 0; k < 3; k++) {
          const v = idx[t * 3 + k]!;
          let mapped = remap[v]!;
          if (mapped < 0) {
            mapped = b.positions.length / 3;
            remap[v] = mapped;
            b.positions.push(pos[v * 3]!, pos[v * 3 + 1]!, pos[v * 3 + 2]!);
            if (nrm) b.normals.push(nrm[v * 3]!, nrm[v * 3 + 1]!, nrm[v * 3 + 2]!);
          }
          b.indices.push(mapped);
        }
      }
    }
  }

  return [...builders.values()]
    .filter((b) => b.indices.length > 0)
    .map((b) => ({
      color: b.color,
      ...(b.body === undefined ? {} : { body: b.body }),
      positions: new Float32Array(b.positions),
      normals: new Float32Array(b.normals),
      indices: new Uint32Array(b.indices),
    }));
}

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** A glTF document with one mesh and one primitive + material per colour group. */
export function buildDocument(groups: ColorGroup[], name: string): Document {
  const doc = new Document().setLogger(new Logger(Logger.Verbosity.WARN));
  doc.getRoot().getAsset().extras = { units: "mm" };
  const buffer = doc.createBuffer();
  const mesh = doc.createMesh(name);
  for (const g of groups) {
    const key = groupKey(g);
    const material = doc
      .createMaterial(key)
      .setBaseColorFactor([srgbToLinear(g.color[0]), srgbToLinear(g.color[1]), srgbToLinear(g.color[2]), 1])
      .setMetallicFactor(0)
      .setRoughnessFactor(0.55);
    const prim = doc
      .createPrimitive()
      .setMaterial(material)
      .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(g.positions).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType("SCALAR").setArray(g.indices).setBuffer(buffer));
    if (g.normals.length === g.positions.length) {
      prim.setAttribute("NORMAL", doc.createAccessor().setType("VEC3").setArray(g.normals).setBuffer(buffer));
    }
    mesh.addPrimitive(prim);
  }
  const node = doc.createNode(name).setMesh(mesh);
  doc.createScene(name).addChild(node);
  return doc;
}

let ioPromise: Promise<WebIO> | undefined;

/** glTF IO with meshopt encoder/decoder and quantization registered. */
export function gltfIO(): Promise<WebIO> {
  ioPromise ??= Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready, MeshoptSimplifier.ready]).then(() =>
    new WebIO()
      .registerExtensions([EXTMeshoptCompression, KHRMeshQuantization])
      .registerDependencies({ "meshopt.encoder": MeshoptEncoder, "meshopt.decoder": MeshoptDecoder }),
  );
  return ioPromise;
}

export function triangleCount(doc: Document): number {
  let n = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      n += (prim.getIndices()?.getCount() ?? prim.getAttribute("POSITION")?.getCount() ?? 0) / 3;
    }
  }
  return n;
}

async function encode(groups: ColorGroup[], name: string, lod: boolean): Promise<{ glb: Uint8Array; triangles: number }> {
  const io = await gltfIO();
  const doc = buildDocument(groups, name);
  const steps = [weld()];
  if (lod) steps.push(simplify({ simplifier: MeshoptSimplifier, ratio: LOD_RATIO, error: LOD_ERROR }));
  await doc.transform(...steps);
  const triangles = triangleCount(doc);
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: "medium" }));
  return { glb: await io.writeBinary(doc), triangles };
}

function bounds(groups: ColorGroup[]): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const g of groups) {
    for (let i = 0; i < g.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const v = g.positions[i + k]!;
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
    }
  }
  return { min, max };
}

/** Share of B-rep faces that got no triangles. */
export function missingShare(result: OcctResult): number {
  let faces = 0;
  let missing = 0;
  for (const m of result.meshes ?? []) {
    for (const f of m.brep_faces) {
      faces++;
      if (f.last < f.first) missing++;
    }
  }
  return faces ? missing / faces : 0;
}

/** Triangulates a STEP file with OpenCascade, grouped by colour. */
export function triangulate(occt: Occt, step: Uint8Array, name: string): ColorGroup[] {
  let result = occt.ReadStepFile(step, MESH_PARAMS);
  const missing = missingShare(result);
  if (missing >= RETRY_SHARE) {
    const finer = occt.ReadStepFile(step, RETRY_PARAMS);
    if (finer.success && missingShare(finer) < missing) result = finer;
  }
  if (!result.success || result.meshes.length === 0) {
    throw new Error(`OpenCascade could not read ${name}`);
  }
  orientShells(result);
  const groups = groupByColor(result, onlyColor(step) ?? DEFAULT_COLOR, (m) => paintOf(name, m));
  if (groups.length === 0) {
    throw new Error(
      `OpenCascade read ${result.meshes.length} bodies from ${name} but could not triangulate any of them; re-export the STEP from CAD as solid bodies (or simplified)`,
    );
  }
  return groups;
}

/** Encodes colour groups as the full and LOD GLB meshes. */
export async function encodeMesh(groups: ColorGroup[], name: string): Promise<ConvertedMesh> {
  const full = await encode(groups, name, false);
  const lod = await encode(groups, name, true);
  const { min, max } = bounds(groups);
  return {
    glb: full.glb,
    lod: lod.glb,
    triangles: full.triangles,
    lodTriangles: lod.triangles,
    colors: [...new Set(groups.map((g) => colorKey(g.color)))],
    boundsMin: min,
    boundsMax: max,
  };
}

/** Triangulates a STEP file and encodes the full and LOD GLB meshes. */
export async function convertStepMesh(occt: Occt, step: Uint8Array, name: string): Promise<ConvertedMesh> {
  return encodeMesh(triangulate(occt, step, name), name);
}
