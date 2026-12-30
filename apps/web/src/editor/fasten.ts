// One-click fastening (ADR 0010): every stack of lined-up holes without a
// screw gets a screw of the right length and, when it goes right through, a
// nut. Tapped holes (motor faces) and standoffs take the screw without a nut;
// a nut already sitting at one end is used as it is.
// Pure maths, no scene access, so it is unit-tested.

import * as THREE from "three";
import { familyOf, rootEnd, endOf, type SnapConnector } from "./snap";
import type { JointPart, Stack } from "./joints";

export interface ScrewSpec {
  part: string;
  family: string;
  /** Shaft length (mm). */
  length: number;
  /** The shaft connector in the part's own frame. */
  shaft: SnapConnector;
}

export interface NutSpec {
  part: string;
  family: string;
  /** Thickness (mm). */
  length: number;
  hole: SnapConnector;
}

export interface FastenCatalog {
  screws: ScrewSpec[];
  nuts: NutSpec[];
}

export interface FastenItem {
  part: string;
  matrix: THREE.Matrix4;
}

export interface FastenPlan {
  items: FastenItem[];
  /** Stacks fastened. */
  fastened: number;
  /** Stacks left alone, with the reason. */
  skipped: { stack: Stack; reason: string }[];
}

/** A screw must engage a tapped hole by at least this much (mm), or all of it when shorter. */
const MIN_THREAD = 3;

/** Picks the fasteners: headed screws by length, the thinnest plain nut per size. */
export function buildFastenCatalog(entries: { part: string; kind: "screw" | "nut"; name: string; connectors: SnapConnector[] }[]): FastenCatalog {
  const screws: ScrewSpec[] = [];
  const nuts: NutSpec[] = [];
  for (const e of entries) {
    if (e.kind === "screw") {
      if (/set screw/i.test(e.name) || e.connectors.length !== 1) continue;
      const shaft = e.connectors[0]!;
      if (!shaft.kind.startsWith("shaft")) continue;
      screws.push({ part: e.part, family: familyOf(shaft.kind), length: shaft.length, shaft });
    } else {
      if (e.connectors.length !== 1) continue;
      const hole = e.connectors[0]!;
      if (hole.kind.startsWith("shaft")) continue;
      nuts.push({ part: e.part, family: familyOf(hole.kind), length: hole.length, hole });
    }
  }
  // Button heads before other heads at the same length (they are listed first in the store).
  screws.sort((a, b) => a.length - b.length);
  nuts.sort((a, b) => a.length - b.length);
  return { screws, nuts };
}

/** Rigid transform taking a local connector end and direction onto a world point and direction. */
function placeAlong(localPoint: THREE.Vector3, localDir: THREE.Vector3, point: THREE.Vector3, dir: THREE.Vector3): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromUnitVectors(localDir.clone().normalize(), dir.clone().normalize());
  const t = point.clone().sub(localPoint.clone().applyQuaternion(q));
  return new THREE.Matrix4().compose(t, q, new THREE.Vector3(1, 1, 1));
}

/**
 * Screws (and nuts) for the given stacks. The head goes on the side facing
 * `eye` unless one end is threaded (tapped hole, standoff) or already has a nut.
 */
export function planFastening(stacks: readonly Stack[], parts: ReadonlyMap<string, JointPart>, catalog: FastenCatalog, eye: THREE.Vector3): FastenPlan {
  const items: FastenItem[] = [];
  const skipped: FastenPlan["skipped"] = [];
  let fastened = 0;
  for (const stack of stacks) {
    if (stack.fastened) continue;
    const family = familyOf(stack.holes[0]!.kind);
    // The hole at each end of the stack, and what it is.
    const along = (c: SnapConnector) => {
      const t0 = c.start.clone().sub(stack.origin).dot(stack.axis);
      const t1 = t0 + c.length * c.axis.dot(stack.axis);
      return [Math.min(t0, t1), Math.max(t0, t1)] as const;
    };
    const atLo = stack.holes.filter((h) => along(h)[0] <= stack.lo + 0.3);
    const atHi = stack.holes.filter((h) => along(h)[1] >= stack.hi - 0.3);
    const endType = (ends: typeof atLo) => {
      for (const h of ends) {
        const role = parts.get(h.owner)?.role;
        if (h.kind === "hole_m3_tapped") return { kind: "thread" as const, length: Math.min(h.length, stack.hi - stack.lo) };
        if (role === "standoff") return { kind: "thread" as const, length: Math.min(8, h.length / 2) };
        if (role === "nut") return { kind: "nut" as const, length: h.length };
      }
      return { kind: "open" as const, length: 0 };
    };
    const lo = endType(atLo);
    const hi = endType(atHi);
    if (lo.kind !== "open" && hi.kind !== "open") {
      skipped.push({ stack, reason: "both ends are threaded" });
      continue;
    }
    // Head side: away from the threaded or nut end, else facing the viewer.
    let headAtHi: boolean;
    if (lo.kind !== "open") headAtHi = true;
    else if (hi.kind !== "open") headAtHi = false;
    else {
      const mid = stack.origin.clone().addScaledVector(stack.axis, (stack.lo + stack.hi) / 2);
      headAtHi = eye.clone().sub(mid).dot(stack.axis) >= 0;
    }
    const far = headAtHi ? lo : hi;
    const thickness = stack.hi - stack.lo;
    const screws = catalog.screws.filter((s) => s.family === family);
    const nut = catalog.nuts.find((n) => n.family === family);
    let screw: ScrewSpec | undefined;
    let addNut = false;
    if (far.kind === "thread") {
      const through = thickness - far.length;
      const min = through + Math.min(MIN_THREAD, far.length);
      const max = through + far.length + 0.01;
      screw = screws.find((s) => s.length >= min - 0.01 && s.length <= max) ?? [...screws].reverse().find((s) => s.length <= max && s.length >= through + 1);
      if (!screw) {
        skipped.push({ stack, reason: `no M${family} screw fits ${through.toFixed(1)} mm plus the thread` });
        continue;
      }
    } else if (far.kind === "nut") {
      screw = screws.find((s) => s.length >= thickness - 0.5);
      if (!screw) {
        skipped.push({ stack, reason: `${thickness.toFixed(1)} mm is longer than the longest M${family} screw` });
        continue;
      }
    } else {
      if (!nut) {
        skipped.push({ stack, reason: `no M${family} nut in the library` });
        continue;
      }
      screw = screws.find((s) => s.length >= thickness + nut.length - 0.01);
      if (!screw) {
        skipped.push({ stack, reason: `${thickness.toFixed(1)} mm plus a nut is longer than the longest M${family} screw` });
        continue;
      }
      addNut = true;
    }
    if (!screw) continue;

    const dir = headAtHi ? stack.axis.clone().negate() : stack.axis.clone();
    const entry = stack.origin.clone().addScaledVector(stack.axis, headAtHi ? stack.hi : stack.lo);
    const exit = stack.origin.clone().addScaledVector(stack.axis, headAtHi ? stack.lo : stack.hi);
    const root = rootEnd(screw.shaft);
    const tipDir = root === 0 ? screw.shaft.axis.clone() : screw.shaft.axis.clone().negate();
    items.push({ part: screw.part, matrix: placeAlong(endOf(screw.shaft, root), tipDir, entry, dir) });
    if (addNut && nut) items.push({ part: nut.part, matrix: placeAlong(nut.hole.start, nut.hole.axis, exit, dir) });
    fastened++;
  }
  return { items, fastened, skipped };
}
