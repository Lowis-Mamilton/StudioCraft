// Loads part GLBs into plain float geometries, one per colour (the STEP's, or
// what the parts admin painted over it, ADR 0015), with the
// node transforms baked in and a BVH for fast picking.

import { MeshoptDecoder } from "meshoptimizer";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import { paintOf } from "../parts/partFile";
import { partsBase } from "./library";

// BVH-accelerated raycasting for every Mesh, including InstancedMesh's per-instance tests.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

declare module "three" {
  interface BufferGeometry {
    computeBoundsTree: typeof computeBoundsTree;
    disposeBoundsTree: typeof disposeBoundsTree;
  }
}

export interface PartPrimitive {
  geometry: THREE.BufferGeometry;
  /** Colour (linear). */
  color: THREE.Color;
}

export interface PartMesh {
  primitives: PartPrimitive[];
  box: THREE.Box3;
}

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const cache = new Map<string, Promise<PartMesh>>();

/** Quantized or interleaved attributes become plain Float32 so transforms can be baked in. */
function toFloat(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, size: number): THREE.BufferAttribute {
  const out = new Float32Array(attr.count * size);
  for (let i = 0; i < attr.count; i++) {
    out[i * size] = attr.getX(i);
    if (size > 1) out[i * size + 1] = attr.getY(i);
    if (size > 2) out[i * size + 2] = attr.getZ(i);
  }
  return new THREE.BufferAttribute(out, size);
}

export function parsePartGlb(data: ArrayBuffer, paint?: Record<string, string>): Promise<PartMesh> {
  return new Promise((resolve, reject) => {
    loader.parse(
      data,
      "",
      (gltf) => {
        gltf.scene.updateMatrixWorld(true);
        const byColor = new Map<string, { color: THREE.Color; geometries: THREE.BufferGeometry[] }>();
        gltf.scene.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          const material = mesh.material as THREE.MeshStandardMaterial;
          const src = mesh.geometry;
          const g = new THREE.BufferGeometry();
          g.setAttribute("position", toFloat(src.getAttribute("position"), 3));
          if (src.getAttribute("normal")) g.setAttribute("normal", toFloat(src.getAttribute("normal"), 3));
          if (src.index) g.setIndex(src.index.clone());
          g.applyMatrix4(mesh.matrixWorld);
          if (!g.getAttribute("normal")) g.computeVertexNormals();
          const painted = paintOf(material.name, paint);
          const color = painted ? new THREE.Color(painted) : material.color.clone();
          const key = color.getHexString();
          if (!byColor.has(key)) byColor.set(key, { color, geometries: [] });
          byColor.get(key)!.geometries.push(g);
        });
        const primitives: PartPrimitive[] = [];
        const box = new THREE.Box3();
        for (const { color, geometries } of byColor.values()) {
          const geometry = geometries.length === 1 ? geometries[0]! : mergeGeometries(geometries);
          geometry.computeBoundingBox();
          geometry.computeBoundingSphere();
          geometry.computeBoundsTree();
          box.union(geometry.boundingBox!);
          primitives.push({ geometry, color });
        }
        resolve({ primitives, box });
      },
      reject,
    );
  });
}

/** Indexed position + normal geometries concatenated into one. */
function mergeGeometries(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let vertices = 0;
  let indices = 0;
  for (const g of list) {
    vertices += g.getAttribute("position").count;
    indices += g.index ? g.index.count : g.getAttribute("position").count;
  }
  const pos = new Float32Array(vertices * 3);
  const nor = new Float32Array(vertices * 3);
  const idx = new Uint32Array(indices);
  let v = 0;
  let k = 0;
  for (const g of list) {
    const p = g.getAttribute("position").array as Float32Array;
    const n = g.getAttribute("normal").array as Float32Array;
    pos.set(p, v * 3);
    nor.set(n, v * 3);
    const count = g.getAttribute("position").count;
    if (g.index) for (let i = 0; i < g.index.count; i++) idx[k++] = g.index.getX(i) + v;
    else for (let i = 0; i < count; i++) idx[k++] = i + v;
    v += count;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

/** The mesh of a part file name (`<id>.glb` or `<id>.lod.glb`) in its colours, loaded once. */
export function loadPartMesh(file: string, paint?: Record<string, string>): Promise<PartMesh> {
  let p = cache.get(file);
  if (!p) {
    p = fetch(`${partsBase()}${encodeURIComponent(file)}`)
      .then((r) => {
        if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((data) => parsePartGlb(data, paint));
    p.catch(() => cache.delete(file));
    cache.set(file, p);
  }
  return p;
}
