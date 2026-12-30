// The scene the path tracer renders: every visible part baked into world
// space and merged into one mesh per render material, so a model of 1000+
// parts becomes a handful of meshes and one BVH build (ADR 0009).

import * as THREE from "three";
import type { Library } from "../library/library";
import { loadPartMesh, type PartMesh } from "../library/meshes";
import { lowDetailParts } from "./detail";
import { materialFor, materialKey, type RenderMaterialSpec } from "./materials";

/** A part instance in world space, e.g. an entry of `flatten(model, assemblyId)`. */
export interface RenderItem {
  part: string;
  matrix: THREE.Matrix4;
  hidden?: boolean;
}

export interface RenderScene {
  scene: THREE.Scene;
  /** World bounds of the parts (empty when nothing is visible). */
  bounds: THREE.Box3;
  /** One merged mesh per material. */
  meshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
  /** Disc under the model that fades out at its rim; the lighting sets its look. */
  floor: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  triangles: number;
  /** Instances drawn with their low-detail mesh. */
  simplified: number;
  /** Parts whose mesh could not be loaded (left out). */
  missing: string[];
  dispose(): void;
}

export interface BuildOptions {
  /**
   * Which meshes to use: "low" for all parts (phones and tablets), "full", or
   * "auto" (default): full detail unless the model is too big (see detail.ts).
   */
  detail?: "full" | "low" | "auto";
  signal?: AbortSignal;
  /** Meshes loaded so far, of `total`. */
  onProgress?: (loaded: number, total: number) => void;
}

interface Batch {
  spec: RenderMaterialSpec;
  entries: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[];
  vertices: number;
  indices: number;
}

export async function buildRenderScene(items: readonly RenderItem[], library: Pick<Library, "parts">, options: BuildOptions = {}): Promise<RenderScene> {
  const { detail = "auto", signal, onProgress } = options;
  const byPart = new Map<string, THREE.Matrix4[]>();
  for (const item of items) {
    if (item.hidden) continue;
    if (!byPart.has(item.part)) byPart.set(item.part, []);
    byPart.get(item.part)!.push(item.matrix);
  }
  const counts = new Map([...byPart].map(([part, list]) => [part, list.length]));
  const low = detail === "low" ? new Set(byPart.keys()) : detail === "full" ? new Set<string>() : lowDetailParts(counts, library.parts);

  // Load each part's mesh once.
  let loaded = 0;
  onProgress?.(0, byPart.size);
  const missing: string[] = [];
  const meshes = new Map<string, PartMesh>();
  await Promise.all(
    [...byPart.keys()].map(async (part) => {
      const info = library.parts.get(part);
      try {
        // Without internet a device may hold only the small mesh.
        const full = () => loadPartMesh(info!.glb, info!.paint).catch(() => loadPartMesh(info!.lod, info!.paint));
        meshes.set(part, await (!info ? loadPartMesh(`${part}.glb`) : low.has(part) ? loadPartMesh(info.lod, info.paint) : full()));
      } catch (e) {
        console.error(e);
        missing.push(part);
      }
      onProgress?.(++loaded, byPart.size);
    }),
  );
  signal?.throwIfAborted();

  // Sort every colour of every instance into its material.
  const batches = new Map<string, Batch>();
  for (const [part, matrices] of byPart) {
    const mesh = meshes.get(part);
    if (!mesh) continue;
    const info = library.parts.get(part);
    for (const prim of mesh.primitives) {
      const spec = materialFor(`#${prim.color.getHexString(THREE.SRGBColorSpace)}`, info?.category ?? "Other", info?.name ?? part);
      const key = materialKey(spec);
      let batch = batches.get(key);
      if (!batch) batches.set(key, (batch = { spec, entries: [], vertices: 0, indices: 0 }));
      const vertices = prim.geometry.getAttribute("position").count;
      const indices = prim.geometry.index?.count ?? vertices;
      for (const matrix of matrices) {
        batch.entries.push({ geometry: prim.geometry, matrix });
        batch.vertices += vertices;
        batch.indices += indices;
      }
    }
  }

  const scene = new THREE.Scene();
  const out: RenderScene["meshes"] = [];
  const bounds = new THREE.Box3();
  // The path tracer wants tangents and computes them (slowly, from empty
  // UVs) when missing; no material here uses them, so all meshes share zeros.
  const zeros = new Float32Array(Math.max(0, ...[...batches.values()].map((b) => b.vertices)) * 4);
  let triangles = 0;
  for (const batch of batches.values()) {
    // Yield between materials so the page stays responsive.
    await new Promise((r) => setTimeout(r));
    signal?.throwIfAborted();
    const geometry = merge(batch);
    geometry.setAttribute("tangent", new THREE.BufferAttribute(zeros.subarray(0, batch.vertices * 4), 4));
    geometry.computeBoundingBox();
    bounds.union(geometry.boundingBox!);
    triangles += batch.indices / 3;
    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(batch.spec.color),
      metalness: batch.spec.metalness,
      roughness: batch.spec.roughness,
      side: THREE.DoubleSide,
    });
    material.name = materialKey(batch.spec);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = material.name;
    out.push(mesh);
    scene.add(mesh);
  }

  const floor = makeFloor(bounds);
  scene.add(floor);
  scene.updateMatrixWorld(true);

  return {
    scene,
    bounds,
    meshes: out,
    floor,
    triangles,
    simplified: [...low].reduce((n, part) => n + (meshes.has(part) ? counts.get(part)! : 0), 0),
    missing,
    dispose() {
      for (const m of [...out, floor]) {
        m.geometry.dispose();
        m.material.alphaMap?.dispose();
        m.material.dispose();
      }
      scene.clear();
    },
  };
}

/** One geometry of all entries, transformed to world space. */
function merge(batch: Batch): THREE.BufferGeometry {
  const pos = new Float32Array(batch.vertices * 3);
  const nor = new Float32Array(batch.vertices * 3);
  const idx = new Uint32Array(batch.indices);
  const normalMatrix = new THREE.Matrix3();
  let v = 0;
  let k = 0;
  for (const { geometry, matrix } of batch.entries) {
    const p = geometry.getAttribute("position").array as Float32Array;
    const n = geometry.getAttribute("normal").array as Float32Array;
    const e = matrix.elements;
    const m = normalMatrix.getNormalMatrix(matrix).elements;
    const count = p.length / 3;
    for (let i = 0, o = v * 3; i < count; i++, o += 3) {
      const j = i * 3;
      const x = p[j]!, y = p[j + 1]!, z = p[j + 2]!;
      pos[o] = e[0]! * x + e[4]! * y + e[8]! * z + e[12]!;
      pos[o + 1] = e[1]! * x + e[5]! * y + e[9]! * z + e[13]!;
      pos[o + 2] = e[2]! * x + e[6]! * y + e[10]! * z + e[14]!;
      const a = n[j]!, b = n[j + 1]!, c = n[j + 2]!;
      const nx = m[0]! * a + m[3]! * b + m[6]! * c;
      const ny = m[1]! * a + m[4]! * b + m[7]! * c;
      const nz = m[2]! * a + m[5]! * b + m[8]! * c;
      const l = Math.hypot(nx, ny, nz) || 1;
      nor[o] = nx / l;
      nor[o + 1] = ny / l;
      nor[o + 2] = nz / l;
    }
    // A mirroring transform turns triangles inside out: swap the winding back.
    const flip = matrix.determinant() < 0;
    const index = geometry.index?.array;
    const tris = (index ? index.length : count) / 3;
    for (let t = 0; t < tris; t++) {
      const a = index ? index[t * 3]! : t * 3;
      const b = index ? index[t * 3 + 1]! : t * 3 + 1;
      const c = index ? index[t * 3 + 2]! : t * 3 + 2;
      idx[k++] = a + v;
      idx[k++] = (flip ? c : b) + v;
      idx[k++] = (flip ? b : c) + v;
    }
    v += count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/** A wide disc just under the lowest part, opaque in the middle and fading to nothing at the rim. */
function makeFloor(bounds: THREE.Box3): RenderScene["floor"] {
  const sphere = bounds.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 100) : bounds.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 20) * 8;
  const geometry = new THREE.CircleGeometry(radius, 96).rotateX(-Math.PI / 2);
  geometry.translate(sphere.center.x, (bounds.isEmpty() ? 0 : bounds.min.y) - 0.02, sphere.center.z);
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, transparent: true, alphaMap: fadeTexture() });
  material.name = "floor";
  const floor = new THREE.Mesh(geometry, material);
  floor.name = "floor";
  return floor;
}

/** Radial alpha: 1 inside 15 % of the radius, smoothly down to 0 at the rim. */
function fadeTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5) * 2;
      const t = THREE.MathUtils.clamp((r - 0.15) / 0.85, 0, 1);
      const a = Math.round(255 * (1 - t * t * (3 - 2 * t)));
      data.fill(a, (y * size + x) * 4, (y * size + x) * 4 + 4);
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.needsUpdate = true;
  return texture;
}
