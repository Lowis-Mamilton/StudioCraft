import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ConnectorKind } from "../parts/partFile";
import { anchorFor, findSnap, mating, mouthUnderRay, seat, SnapIndex, type SnapConnector, SNAP_RADIUS, type TargetConnector, transformConnector } from "./snap";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const conn = (id: string, kind: ConnectorKind, start: THREE.Vector3, axis: THREE.Vector3, length: number, center = v(0, 0, 0), radius = 2.1): SnapConnector => ({
  id,
  kind,
  start,
  axis: axis.clone().normalize(),
  length,
  radius,
  center,
});
/** A flat beam of `n` M4 holes along X at height y (holes span y..y+1.6, axis −Y like the real parts). */
const beam = (n: number, x0: number, y: number, z = 0, owner = "b") =>
  Array.from({ length: n }, (_, i) => ({ ...conn(`${owner}${i}`, "hole_m4", v(x0 + 8 * i, y + 1.6, z), v(0, -1, 0), 1.6, v(x0 + 4 * (n - 1), y + 0.8, z)), owner })) as TargetConnector[];
const moved = (cs: SnapConnector[], m: THREE.Matrix4) => cs.map((c) => transformConnector(c, m));
const translation = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixPosition(m);
const rotationOf = (m: THREE.Matrix4) => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(m));

describe("mating", () => {
  it("pairs holes flush, shafts into holes, and keeps D shapes apart", () => {
    expect(mating("hole_m4", "hole_m4")).toBe("flush");
    expect(mating("shaft4", "hole_m4")).toBe("insert");
    expect(mating("hole_m4", "shaft4")).toBe("slide");
    expect(mating("shaft4", "shaft4")).toBeNull();
    expect(mating("shaft4", "bore_d4")).toBeNull();
    expect(mating("shaft_d4", "bore_d4")).toBe("insert");
    expect(mating("hole_m3", "hole_m4")).toBeNull();
  });
});

describe("seat", () => {
  it("stacks a hole flush on top of or under a target hole, whichever is nearer", () => {
    const t = beam(1, 0, 0)[0]!;
    const above = conn("m", "hole_m4", v(1, 3.1, 0.5), v(0, -1, 0), 1.6); // spans 1.5..3.1
    expect(seat(above, t)!.toArray().map((x) => +x.toFixed(6))).toEqual([-1, 0.1, -0.5]);
    // Mostly overlapping (spans 0.2..1.8): on top is 1.4 mm away, underneath 1.8 mm.
    const overlap = conn("m", "hole_m4", v(0, 0.2, 0), v(0, 1, 0), 1.6);
    expect(+seat(overlap, t)!.y.toFixed(6)).toBe(1.4);
    const under = conn("m", "hole_m4", v(0, -0.3, 0), v(0, 1, 0), 1.6); // spans -0.3..1.3
    expect(+seat(under, t)!.y.toFixed(6)).toBe(-1.3);
  });

  it("rests a screw's head side on the face it enters", () => {
    const t = beam(1, 0, 0)[0]!; // hole spans y 0..1.6
    // Screw pointing down, head above: root at y=10, tip at y=4, centre above.
    const screw = conn("s", "shaft4", v(0.5, 10, 0), v(0, -1, 0), 6, v(0, 10.8, 0), 2);
    expect(seat(screw, t)!.toArray().map((x) => +x.toFixed(6))).toEqual([-0.5, -8.4, 0]);
  });

  it("keeps a plain shaft's depth, centring it in the hole", () => {
    const t = beam(1, 0, 0)[0]!;
    const shaft = conn("s", "shaft4", v(0.5, 30, 0), v(0, -1, 0), 40, v(0.5, 10, 0), 2); // y 30..-10, middle = centre
    expect(seat(shaft, t)!.toArray().map((x) => +x.toFixed(6))).toEqual([-0.5, 0, 0]);
  });

  it("slides a hole along a shaft without moving it lengthwise, flush at the ends", () => {
    const shaft = conn("s", "shaft4", v(0, 0, 0), v(0, 1, 0), 40, v(0, 20, 0), 2);
    const mid = conn("h", "hole_m4", v(1, 20, 0), v(0, 1, 0), 1.6);
    expect(seat(mid, shaft)!.toArray()).toEqual([-1, 0, 0]);
    const nearTip = conn("h", "hole_m4", v(0, 37.5, 0), v(0, 1, 0), 1.6);
    expect(+seat(nearTip, shaft)!.y.toFixed(6)).toBe(0.9);
  });
});

describe("findSnap", () => {
  const index = new SnapIndex(beam(5, 0, 0));

  it("moves by translation only and never turns the part", () => {
    // A flat 3-hole beam hovering above, tilted by 1 degree.
    const tilt = new THREE.Matrix4().makeRotationZ(THREE.MathUtils.degToRad(1));
    const hovering = moved(beam(3, 0, 0, 0, "m"), tilt.clone().setPosition(9, 2.5, 1));
    const snap = findSnap(hovering, index)!;
    expect(snap).not.toBeNull();
    expect(rotationOf(snap.delta).angleTo(new THREE.Quaternion())).toBeLessThan(1e-9);
  });

  it("lines up all three holes of a beam laid on another", () => {
    const hovering = moved(beam(3, 0, 0, 0, "m"), new THREE.Matrix4().makeTranslation(9.5, 2.4, 0.8));
    const snap = findSnap(hovering, index)!;
    expect(snap.pairs).toHaveLength(3);
    expect(translation(snap.delta).toArray().map((x) => +x.toFixed(6))).toEqual([-1.5, -0.8, -0.8]);
  });

  it("ignores axes that are not parallel unless rotation is allowed", () => {
    const side = moved(beam(1, 0, 0, 0, "m"), new THREE.Matrix4().makeRotationX(Math.PI / 2).setPosition(0.5, 2, 0));
    expect(findSnap(side, index)).toBeNull();
    const snap = findSnap(side, index, { allowRotation: true })!;
    expect(snap).not.toBeNull();
    expect(snap.turn).toBeCloseTo(90, 6);
  });

  it("does not reach further than the snap radius", () => {
    const far = moved(beam(1, 0, 0, 0, "m"), new THREE.Matrix4().makeTranslation(4, 1.6 + SNAP_RADIUS + 0.5, 0));
    expect(findSnap(far, index)).toBeNull();
  });

  it("prefers lining up a row of holes over the single nearest hole", () => {
    // Targets: a lone hole right under the pointer, and a row of three further away.
    const lone = beam(1, 100, 0, 0, "lone");
    const row = beam(3, 100, 0, 20, "row");
    const idx = new SnapIndex([...lone, ...row]);
    // Moving: three holes; the first is 0.5 mm from the lone hole, the row is 2 mm off.
    const m = [conn("a", "hole_m4", v(100.5, 3.2, 0), v(0, -1, 0), 1.6), ...beam(3, 102, 1.6, 20, "m")];
    const snap = findSnap(m, idx)!;
    expect(snap.pairs.length).toBe(3);
    expect(snap.pairs.every((p) => p.target.owner === "row")).toBe(true);
  });
});

describe("snapping across the screen", () => {
  const index = new SnapIndex(beam(5, 0, 0));
  const view = v(0, -1, -1).normalize(); // looking down at 45°

  it("snaps what looks lined up on screen, even 20 mm off in depth", () => {
    // The hovering beam sits 20 mm along the view ray from a stacked pose, 1 mm off across the screen.
    const offset = view.clone().multiplyScalar(-20).add(v(1, 0, 0));
    const hovering = moved(beam(3, 8, 1.6, 0, "m"), new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z));
    expect(findSnap(hovering, index)).toBeNull();
    const snap = findSnap(hovering, index, { depthAxis: view, focus: hovering[0]!.start })!;
    expect(snap.pairs).toHaveLength(3);
    const placed = moved(hovering, snap.delta);
    expect(placed[0]!.start.distanceTo(v(8, 3.2, 0))).toBeLessThan(1e-6);
  });

  it("finds the hole mouth a ray passes through, nearest the eye", () => {
    const ray = new THREE.Ray(v(8.5, 50, 0), v(0, -1, 0));
    const mouth = mouthUnderRay(ray, beam(5, 0, 0))!;
    expect(mouth.point.toArray()).toEqual([8, 1.6, 0]);
    expect(mouth.normal.toArray().map((x) => x + 0)).toEqual([0, 1, 0]);
    expect(mouthUnderRay(new THREE.Ray(v(-50, 0.8, 0), v(1, 0, 0)), beam(5, 0, 0))).toBeNull();
    expect(mouthUnderRay(ray, beam(5, 0, 0), 10)).toBeNull(); // hidden behind a nearer surface
  });
});

describe("SnapIndex", () => {
  it("finds the same targets as a brute-force search, across cell edges and negative coordinates", () => {
    const targets: TargetConnector[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 80 - 40;
    for (let i = 0; i < 300; i++) targets.push({ ...conn(`t${i}`, "hole_m4", v(rnd(), rnd(), rnd()), v(0, 1, 0), 1.6), owner: "x" });
    const idx = new SnapIndex(targets);
    for (let k = 0; k < 50; k++) {
      const p = v(rnd(), rnd(), rnd());
      const got = new Set(idx.near(p, p, 6));
      for (const t of targets) {
        const d = new THREE.Line3(t.start, t.start.clone().addScaledVector(t.axis, t.length)).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p);
        if (d <= 6) expect(got.has(t)).toBe(true);
      }
    }
  });
});

describe("anchorFor", () => {
  it("touches the surface with the facing end of the connector nearest the part's middle", () => {
    const cs = beam(5, 0, 0, 0, "m");
    const box = new THREE.Box3(v(-4.8, 0, -4.8), v(36.8, 1.6, 4.8));
    const a = anchorFor(cs, box, v(0, 1, 0));
    expect(a.connector!.id).toBe("m2");
    expect(a.point.toArray()).toEqual([16, 0, 0]);
    expect(anchorFor(cs, box, v(0, 1, 0), 1).connector!.id).not.toBe("m2");
  });

  it("rests on the lowest point when no connector faces the surface", () => {
    const a = anchorFor([], new THREE.Box3(v(0, 2, 0), v(10, 6, 4)), v(0, 1, 0));
    expect(a.connector).toBeNull();
    expect(a.point.toArray()).toEqual([5, 2, 2]);
  });
});
