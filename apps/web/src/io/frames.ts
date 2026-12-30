// How a Studio part's frame relates to ours (ADR 0008).
//
// A Studio part (`MX<code>.dat`) is a mesh in LDraw units with -Y up, in a
// frame chosen by whoever made it; our part mesh is the STEP file in
// millimetres. public/parts/studio-frames.json (made by
// tools/studio-frames.ts) records, per Studio file, the rigid transform F
// from our STEP frame to the Studio part frame (millimetres, LDraw axes):
//
//   p_studio_mm = rotation · p_step + translation
//
// A type-1 line places the Studio part with M (LDU, LDraw axes). With
// K = diag(0.4, -0.4, -0.4) (LDU → mm, LDraw → Y-up) the part's matrix is
//
//   matrix = (K · M · K⁻¹) · C · F,   C = diag(1, -1, -1)
//
// and a submodel instance is just K · M · K⁻¹.

import * as THREE from "three";
import type { DatSignature } from "./ldraw";
import { MM_PER_LDU } from "./ldraw";

export type Vec3 = [number, number, number];

export interface StudioFrame {
  /** Our part id (STEP file name). */
  part: string;
  /** 3×3 rotation, STEP axes → Studio part axes, column-major (THREE.Matrix3.elements). */
  rotation: number[];
  /** Millimetres, in the Studio part frame. */
  translation: Vec3;
  /** The Studio .dat the frame was measured on (LDU), to recognise other versions. */
  dat: DatSignature;
  /** Our part's bounds centre (STEP mm). */
  center: Vec3;
  /**
   * The Studio file is only a piece of our part (Studio splits some wheels
   * into rim and tyre); instances of pieces that land on the same spot are
   * imported as one part.
   */
  piece?: boolean;
  /** Only a mirror image fits: the closest proper rotation is used. */
  mirrored?: boolean;
  /** How the part was found: by file name, by a hand-made alias, or by shape alone. */
  match: "name" | "alias" | "geometry";
  /** Fit of the Studio mesh on ours (mm) and share of our surface it covers. */
  fit: { median: number; p90: number; coverage: number };
  /** Studio hole/shaft axes that land on one of our connectors. */
  connectors?: { matched: number; total: number };
}

export interface StudioFrames {
  formatVersion: 1;
  /** Studio file name (lower case, no ".dat") → frame. */
  frames: Record<string, StudioFrame>;
  /** Studio files with no matching part, and why. */
  unmapped: Record<string, string>;
}

/** "MX07-0008-L.dat" → "mx07-0008-l": the key of studio-frames.json. */
export const studioKey = (file: string) =>
  file
    .trim()
    .replace(/\\/g, "/")
    .replace(/^.*\//, "")
    .replace(/\.dat$/i, "")
    .toLowerCase();

/** Loose form for matching names: lower case, letters and digits only. */
export const looseName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A Studio file name in loose form, without the "MX" prefix of MATRIX parts. */
export const looseStudioName = (file: string) => looseName(studioKey(file).replace(/^mx/, ""));

const K = new THREE.Matrix4().makeScale(MM_PER_LDU, -MM_PER_LDU, -MM_PER_LDU);
const K_INV = K.clone().invert();
const C = new THREE.Matrix4().makeScale(1, -1, -1);

/**
 * The 3×3 part of a type-1 line, made exactly orthonormal (Studio writes
 * values like 1.000004). Returns null for mirrored or degenerate matrices.
 */
export function orthonormalize(values: number[]): number[] | null {
  // Rows as written: a b c / d e f / g h i (values[3..11]).
  let m = new THREE.Matrix3().set(
    values[3]!, values[4]!, values[5]!,
    values[6]!, values[7]!, values[8]!,
    values[9]!, values[10]!, values[11]!,
  );
  const det = m.determinant();
  if (!(det > 1e-6)) return null;
  // Polar decomposition by Newton iteration: R ← (R + R⁻ᵀ) / 2.
  for (let i = 0; i < 8; i++) {
    const inv = m.clone().invert().transpose();
    const next = new THREE.Matrix3().fromArray(m.elements.map((v, k) => (v + inv.elements[k]!) / 2));
    const delta = next.elements.reduce((s, v, k) => s + Math.abs(v - m.elements[k]!), 0);
    m = next;
    if (delta < 1e-12) break;
  }
  return m.elements.slice();
}

/** The scene transform (mm, Y up) of a type-1 line; null if mirrored or degenerate. */
export function ldrawToScene(values: number[]): THREE.Matrix4 | null {
  const r = orthonormalize(values);
  if (!r) return null;
  const m = new THREE.Matrix4().set(
    r[0]!, r[3]!, r[6]!, values[0]!,
    r[1]!, r[4]!, r[7]!, values[1]!,
    r[2]!, r[5]!, r[8]!, values[2]!,
    0, 0, 0, 1,
  );
  return m.premultiply(K).multiply(K_INV);
}

/** C · F: from our STEP frame to the Studio part frame with Y up (mm). */
export function frameMatrix(rotation: number[], translation: Vec3): THREE.Matrix4 {
  const r = rotation;
  const f = new THREE.Matrix4().set(
    r[0]!, r[3]!, r[6]!, translation[0],
    r[1]!, r[4]!, r[7]!, translation[1],
    r[2]!, r[5]!, r[8]!, translation[2],
    0, 0, 0, 1,
  );
  return f.premultiply(C);
}

/** Our part's matrix for a Studio part placed with `values` (a type-1 line). */
export function partMatrix(values: number[], frame: Pick<StudioFrame, "rotation" | "translation">): THREE.Matrix4 | null {
  const scene = ldrawToScene(values);
  return scene ? scene.multiply(frameMatrix(frame.rotation, frame.translation)) : null;
}

/** The 24 rotations that map coordinate axes onto signed axes (column-major 3×3). */
export function axisRotations(includeMirrors = false): number[][] {
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const out: number[][] = [];
  for (const p of perms) {
    for (let signs = 0; signs < 8; signs++) {
      const m = new Array<number>(9).fill(0);
      // Column j (STEP axis j) goes to signed axis p[j].
      for (let j = 0; j < 3; j++) m[j * 3 + p[j]!] = signs & (1 << j) ? -1 : 1;
      const det = new THREE.Matrix3().fromArray(m).determinant();
      if (det > 0 || includeMirrors) out.push(m);
    }
  }
  return out;
}

const apply3 = (r: number[], v: Vec3): Vec3 => [
  r[0]! * v[0] + r[3]! * v[1] + r[6]! * v[2],
  r[1]! * v[0] + r[4]! * v[1] + r[7]! * v[2],
  r[2]! * v[0] + r[5]! * v[1] + r[8]! * v[2],
];

const mul3 = (a: number[], b: number[]): number[] => {
  const out = new Array<number>(9).fill(0);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) out[c * 3 + r]! += a[k * 3 + r]! * b[c * 3 + k]!;
  return out;
};

/**
 * The frame for a different version of the Studio part (an .dat embedded in
 * an .io file whose bounds differ from the one the table was made from):
 * finds the axis rotation and shift that turn the table's .dat onto it, using
 * bounds and surface centroid, and composes it with the table's frame.
 * Returns null when no rotation explains the difference.
 */
export function adaptFrame(frame: StudioFrame, other: DatSignature): Pick<StudioFrame, "rotation" | "translation"> | null {
  const size = (s: DatSignature) => [s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2]] as Vec3;
  const mid = (s: DatSignature) => [(s.max[0] + s.min[0]) / 2, (s.max[1] + s.min[1]) / 2, (s.max[2] + s.min[2]) / 2] as Vec3;
  const a = frame.dat;
  const [sa, sb] = [size(a), size(other)];
  const tolerance = (x: number) => 0.05 + 0.002 * Math.abs(x);
  // Centroid offsets from the bounds centre tell the signs apart.
  const oa = a.centroid.map((v, k) => v - mid(a)[k]!) as Vec3;
  const ob = other.centroid.map((v, k) => v - mid(other)[k]!) as Vec3;
  let best: { r: number[]; err: number } | null = null;
  for (const r of axisRotations()) {
    const rs = apply3(r, sa).map(Math.abs);
    if (rs.some((v, k) => Math.abs(v - sb[k]!) > tolerance(sb[k]!))) continue;
    const ro = apply3(r, oa);
    const err = Math.hypot(ro[0] - ob[0], ro[1] - ob[1], ro[2] - ob[2]);
    if (!best || err < best.err - 1e-9) best = { r, err };
  }
  if (!best || best.err > 0.5 + 0.01 * Math.hypot(...sb)) return null;
  // other = R · a + s (LDU); in mm the shift is s · 0.4.
  const ra = apply3(best.r, mid(a));
  const shift = mid(other).map((v, k) => (v - ra[k]!) * MM_PER_LDU) as Vec3;
  const t = apply3(best.r, frame.translation);
  return { rotation: mul3(best.r, frame.rotation), translation: [t[0] + shift[0], t[1] + shift[1], t[2] + shift[2]] };
}

/** Does an embedded .dat match the one a frame was measured on? */
export function sameDat(a: DatSignature, b: DatSignature): boolean {
  const close = (x: number, y: number) => Math.abs(x - y) <= 0.02 + 1e-4 * Math.abs(x);
  return [0, 1, 2].every((k) => close(a.min[k]!, b.min[k]!) && close(a.max[k]!, b.max[k]!));
}
