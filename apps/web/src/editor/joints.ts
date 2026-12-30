// The joint graph (ADR 0010): which parts hold which, found from the
// connectors' geometry every time, never stored. A shaft (screw, quick
// connector, motor shaft) inside a hole joins the two parts; holes of several
// parts lined up face to face form a stack, which a screw fastens. From the
// graph come the model checks: parts not attached to the rest, parts that can
// turn about a single screw line, stacks still waiting for a screw.
// Pure maths on world-space connectors, no scene access, so it is unit-tested.

import * as THREE from "three";
import type { ConnectorKind } from "../parts/partFile";
import { endOf, familyOf, isShaft, mating, SnapIndex, type SnapConnector, type TargetConnector } from "./snap";

/** What a part does in a joint: fasteners link other parts, they are not the structure. */
export type PartRole = "part" | "screw" | "nut" | "spacer" | "standoff";

export const isFastener = (role: PartRole) => role !== "part";

export interface JointPart {
  /** Flat key (path through submodels). */
  key: string;
  /** Item of the edited assembly it belongs to: what gets selected. */
  top: string;
  part: string;
  role: PartRole;
  matrix: THREE.Matrix4;
  /** Connectors in world space. */
  connectors: SnapConnector[];
}

/** A shaft of one part inside a hole of another. */
export interface Joint {
  shaft: TargetConnector;
  hole: TargetConnector;
}

/** Holes of several parts lined up end to end on one line. */
export interface Stack {
  holes: TargetConnector[];
  /** Unit direction of the line (sign fixed so it is the same for every stack on it). */
  axis: THREE.Vector3;
  /** A point of the line; the stack spans origin + axis·[lo, hi]. */
  origin: THREE.Vector3;
  lo: number;
  hi: number;
  /** Keys of the parts whose holes form the stack. */
  parts: string[];
  /** A shaft already goes through it. */
  fastened: boolean;
}

export interface JointGraph {
  joints: Joint[];
  stacks: Stack[];
  /** Parts linked by joints, largest group first (keys). */
  components: string[][];
  /** Parts that can turn: every link to the rest lies on one screw line. Pairs that only hold each other come as one entry. */
  turnable: string[][];
  /** Same part in the same place twice. */
  duplicates: string[][];
}

/** Axes count as parallel within 2°. */
const PARALLEL = Math.cos((2 * Math.PI) / 180);
/** Lines count as one within this distance (mm). */
const COAXIAL = 0.35;
/** Holes touch when the gap between them is at most this (mm). */
const TOUCH = 0.3;
/** A shaft is in a hole when they overlap by more than this along the axis (mm). */
const ENGAGED = 0.5;
/** Kinds a stack is made of: the holes a screw goes through or into. */
const STACK_KINDS = new Set<ConnectorKind>(["hole_m4", "hole_m3", "hole_m3_tapped"]);
/** Joints of these families or D shapes cannot turn. */
const LOCKING_FAMILIES = new Set(["tt", "servo"]);

/** Squared distance from point (x, y, z) to the line of `line` (no allocation: called a lot). */
function lateralSq(line: SnapConnector, x: number, y: number, z: number) {
  const wx = x - line.start.x;
  const wy = y - line.start.y;
  const wz = z - line.start.z;
  const d = wx * line.axis.x + wy * line.axis.y + wz * line.axis.z;
  return wx * wx + wy * wy + wz * wz - d * d;
}

/** Same line within tolerance. */
export function coaxial(a: SnapConnector, b: SnapConnector, tol = COAXIAL): boolean {
  if (Math.abs(a.axis.dot(b.axis)) < PARALLEL) return false;
  const t2 = tol * tol;
  if (lateralSq(a, b.start.x, b.start.y, b.start.z) > t2) return false;
  return lateralSq(a, b.start.x + b.axis.x * b.length, b.start.y + b.axis.y * b.length, b.start.z + b.axis.z * b.length) <= t2;
}

/** Where b lies along a's axis, measured from a.start: [low, high]. */
function spanOn(a: SnapConnector, b: SnapConnector): [number, number] {
  const s = (b.start.x - a.start.x) * a.axis.x + (b.start.y - a.start.y) * a.axis.y + (b.start.z - a.start.z) * a.axis.z;
  const e = s + b.length * b.axis.dot(a.axis);
  return s <= e ? [s, e] : [e, s];
}

/** Direction with a fixed sign, so all stacks on one line agree. */
function canonical(axis: THREE.Vector3): THREE.Vector3 {
  const u = axis.clone();
  const lead = Math.abs(u.x) > 1e-6 ? u.x : Math.abs(u.y) > 1e-6 ? u.y : u.z;
  return lead < 0 ? u.negate() : u;
}

class UnionFind<T> {
  private parent = new Map<T, T>();
  find(x: T): T {
    let p = this.parent.get(x) ?? x;
    if (p !== x) {
      p = this.find(p);
      this.parent.set(x, p);
    }
    return p;
  }
  union(a: T, b: T) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

const locks = (j: Joint) => {
  const kinds = [j.shaft.kind, j.hole.kind];
  return kinds.some((k) => LOCKING_FAMILIES.has(familyOf(k)) || k.includes("_d"));
};

export function analyzeJoints(parts: readonly JointPart[]): JointGraph {
  const byKey = new Map(parts.map((p) => [p.key, p]));
  const all: TargetConnector[] = [];
  for (const p of parts) for (const c of p.connectors) all.push({ ...c, owner: p.key });
  const index = new SnapIndex(all);

  // Shafts inside holes.
  const joints: Joint[] = [];
  for (const s of all) {
    if (!isShaft(s.kind)) continue;
    for (const h of index.near(s.start, endOf(s, 1), 2.5)) {
      if (h.owner === s.owner || isShaft(h.kind) || mating(s.kind, h.kind) !== "insert") continue;
      if (!coaxial(s, h)) continue;
      const [lo, hi] = spanOn(s, h);
      if (Math.min(s.length, hi) - Math.max(0, lo) > ENGAGED) joints.push({ shaft: s, hole: h });
    }
  }

  // Holes lined up face to face.
  const holes = all.filter((c) => STACK_KINDS.has(c.kind));
  const uf = new UnionFind<TargetConnector>();
  for (const a of holes) {
    const fa = familyOf(a.kind);
    for (const b of index.near(a.start, endOf(a, 1), TOUCH + 0.5)) {
      if (b === a || !STACK_KINDS.has(b.kind) || familyOf(b.kind) !== fa || !coaxial(a, b, 0.3)) continue;
      const [lo, hi] = spanOn(a, b);
      if (lo <= a.length + TOUCH && hi >= -TOUCH) uf.union(a, b);
    }
  }
  const groups = new Map<TargetConnector, TargetConnector[]>();
  for (const h of holes) {
    const r = uf.find(h);
    const g = groups.get(r);
    if (g) g.push(h);
    else groups.set(r, [h]);
  }
  const pierced = new Set(joints.map((j) => j.hole));
  const stacks: Stack[] = [];
  for (const g of groups.values()) {
    const owners = [...new Set(g.map((h) => h.owner))];
    if (owners.length < 2) continue;
    const axis = canonical(g[0]!.axis);
    const origin = g[0]!.start.clone();
    let lo = Infinity;
    let hi = -Infinity;
    for (const h of g) {
      const t0 = h.start.clone().sub(origin).dot(axis);
      const t1 = t0 + h.length * h.axis.dot(axis);
      lo = Math.min(lo, t0, t1);
      hi = Math.max(hi, t0, t1);
    }
    stacks.push({ holes: g, axis, origin, lo, hi, parts: owners, fastened: g.some((h) => pierced.has(h)) });
  }

  // Groups of parts held together.
  const linked = new UnionFind<string>();
  for (const j of joints) linked.union(j.shaft.owner, j.hole.owner);
  const comp = new Map<string, string[]>();
  for (const p of parts) {
    const r = linked.find(p.key);
    const list = comp.get(r);
    if (list) list.push(p.key);
    else comp.set(r, [p.key]);
  }
  const components = [...comp.values()].sort((a, b) => b.length - a.length);

  // Links between structural parts, each on a line: through a fastener, or directly (an axle).
  interface Link {
    other: string;
    line: SnapConnector;
    viaFastener: boolean;
    locking: boolean;
  }
  const links = new Map<string, Link[]>();
  const addLink = (a: string, l: Link) => {
    const list = links.get(a);
    if (list) list.push(l);
    else links.set(a, [l]);
  };
  const role = (k: string) => byKey.get(k)?.role ?? "part";
  const jointsOfShaft = new Map<string, Joint[]>();
  for (const j of joints) {
    const list = jointsOfShaft.get(j.shaft.owner);
    if (list) list.push(j);
    else jointsOfShaft.set(j.shaft.owner, [j]);
  }
  for (const j of joints) {
    const a = j.shaft.owner;
    const b = j.hole.owner;
    if (!isFastener(role(a)) && !isFastener(role(b))) {
      addLink(a, { other: b, line: j.shaft, viaFastener: false, locking: locks(j) });
      addLink(b, { other: a, line: j.shaft, viaFastener: false, locking: locks(j) });
    } else if (isFastener(role(a)) && !isFastener(role(b))) {
      // b is held by fastener a: linked to every other structural part a goes through.
      for (const k of jointsOfShaft.get(a) ?? []) {
        if (k.hole.owner === b || isFastener(role(k.hole.owner))) continue;
        addLink(b, { other: k.hole.owner, line: j.shaft, viaFastener: true, locking: locks(j) || locks(k) });
      }
    }
  }
  const turning = new Set<string>();
  for (const p of parts) {
    if (isFastener(p.role)) continue;
    const list = links.get(p.key);
    if (!list?.length) continue;
    if (list.some((l) => l.locking || !l.viaFastener)) continue;
    const first = list[0]!.line;
    if (list.every((l) => coaxial(first, l.line, 0.5))) turning.add(p.key);
  }
  const turnable: string[][] = [];
  const done = new Set<string>();
  for (const k of turning) {
    if (done.has(k)) continue;
    done.add(k);
    const others = [...new Set((links.get(k) ?? []).map((l) => l.other))];
    const partner = others.length === 1 ? others[0]! : null;
    if (partner && turning.has(partner) && !done.has(partner) && new Set((links.get(partner) ?? []).map((l) => l.other)).size === 1) {
      done.add(partner);
      turnable.push([k, partner]);
    } else turnable.push([k]);
  }

  // Same part, same place.
  const seen = new Map<string, string[]>();
  for (const p of parts) {
    const e = p.matrix.elements;
    const sig = [p.part, ...[0, 1, 2, 4, 5, 6, 8, 9, 10].map((i) => Math.round(e[i]! * 100)), ...[12, 13, 14].map((i) => Math.round(e[i]! * 20))].join(",");
    const list = seen.get(sig);
    if (list) list.push(p.key);
    else seen.set(sig, [p.key]);
  }
  const duplicates = [...seen.values()].filter((l) => l.length > 1);

  return { joints, stacks, components, turnable, duplicates };
}
