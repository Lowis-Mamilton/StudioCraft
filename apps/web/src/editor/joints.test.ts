import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ConnectorKind } from "../parts/partFile";
import { buildFastenCatalog, planFastening } from "./fasten";
import { analyzeJoints, type JointPart, type PartRole } from "./joints";
import { endOf, type SnapConnector, transformConnector } from "./snap";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const conn = (id: string, kind: ConnectorKind, start: THREE.Vector3, axis: THREE.Vector3, length: number, center: THREE.Vector3, radius = 2.1): SnapConnector => ({
  id,
  kind,
  start,
  axis: axis.clone().normalize(),
  length,
  radius,
  center,
});
/** A flat beam of `n` M4 holes along X, 1.6 mm thick, lying on height y. */
const beam = (key: string, n: number, x0: number, y: number, role: PartRole = "part", kind: ConnectorKind = "hole_m4"): JointPart => ({
  key,
  top: key,
  part: `beam${n}`,
  role,
  matrix: new THREE.Matrix4().makeTranslation(x0, y, 0),
  connectors: Array.from({ length: n }, (_, i) => conn(`h${i}`, kind, v(x0 + 8 * i, y + 1.6, 0), v(0, -1, 0), 1.6, v(x0 + 4 * (n - 1), y + 0.8, 0))),
});
/** A screw standing with its head at `top`, shaft going down `length`. */
const screw = (key: string, x: number, top: number, length: number): JointPart => ({
  key,
  top: key,
  part: `screw${length}`,
  role: "screw",
  matrix: new THREE.Matrix4().makeTranslation(x, top, 0),
  connectors: [conn("s", "shaft4", v(x, top, 0), v(0, -1, 0), length, v(x, top + 1.5, 0), 2)],
});
const nut = (key: string, x: number, top: number): JointPart => ({
  key,
  top: key,
  part: "nut",
  role: "nut",
  matrix: new THREE.Matrix4().makeTranslation(x, top, 0),
  connectors: [conn("n", "hole_m4", v(x, top, 0), v(0, -1, 0), 3, v(x, top - 1.5, 0), 2)],
});

describe("joint graph", () => {
  it("finds stacks of lined-up holes and which ones a screw fastens", () => {
    const a = beam("a", 3, 0, 0);
    const b = beam("b", 3, 8, 1.6); // two holes over a's holes 1 and 2
    const g = analyzeJoints([a, b]);
    expect(g.stacks).toHaveLength(2);
    expect(g.stacks.every((s) => !s.fastened && s.hi - s.lo === 3.2)).toBe(true);
    expect(g.components).toHaveLength(2); // not fastened yet: two loose parts

    const s = screw("s", 8, 3.2, 8);
    const g2 = analyzeJoints([a, b, s]);
    expect(g2.joints.map((j) => j.hole.owner).sort()).toEqual(["a", "b"]);
    expect(g2.stacks.filter((st) => st.fastened)).toHaveLength(1);
    expect(g2.components[0]!.sort()).toEqual(["a", "b", "s"]);
  });

  it("warns that a part held by one screw can turn, not when held by two", () => {
    const a = beam("a", 3, 0, 0);
    const b = beam("b", 3, 8, 1.6);
    const one = analyzeJoints([a, b, screw("s1", 8, 3.2, 8)]);
    expect(one.turnable).toEqual([["a", "b"]]);
    const two = analyzeJoints([a, b, screw("s1", 8, 3.2, 8), screw("s2", 16, 3.2, 8)]);
    expect(two.turnable).toEqual([]);
  });

  it("does not count stacked holes as attached without a shaft, and finds duplicates", () => {
    const a = beam("a", 2, 0, 0);
    const twin = { ...beam("a2", 2, 0, 0) };
    const g = analyzeJoints([a, twin]);
    expect(g.duplicates).toEqual([["a", "a2"]]);
  });
});

describe("one-click fastening", () => {
  const screwSpec = (length: number) => ({ part: `screw${length}`, kind: "screw" as const, name: `M4 Button Head Screw - ${length}mm`, connectors: [conn("s", "shaft4", v(0, 0, 0), v(0, -1, 0), length, v(0, 1.5, 0), 2)] });
  const catalog = buildFastenCatalog([
    screwSpec(12),
    screwSpec(8),
    { part: "set", kind: "screw", name: "M4 Flat Point set screw - 4mm", connectors: [conn("s", "shaft4", v(0, 0, 0), v(0, -1, 0), 3, v(0, 0, 0), 2)] },
    { part: "nut", kind: "nut", name: "M4 Hex Nut", connectors: [conn("n", "hole_m4", v(0, 1.5, 0), v(0, -1, 0), 3, v(0, 0, 0), 2)] },
    { part: "lock", kind: "nut", name: "M4 Hex Nut With Nylon Lock", connectors: [conn("n", "hole_m4", v(0, 2.5, 0), v(0, -1, 0), 5, v(0, 0, 0), 2)] },
  ]);

  it("leaves set screws out and takes the thinnest nut", () => {
    expect(catalog.screws.map((s) => s.part)).toEqual(["screw8", "screw12"]);
    expect(catalog.nuts[0]!.part).toBe("nut");
  });

  it("puts a screw of the right length through each stack, head towards the viewer, nut on the far side", () => {
    const a = beam("a", 3, 0, 0);
    const b = beam("b", 3, 8, 1.6);
    const parts = [a, b];
    const g = analyzeJoints(parts);
    const plan = planFastening(g.stacks, new Map(parts.map((p) => [p.key, p])), catalog, v(0, 100, 0));
    expect(plan.fastened).toBe(2);
    expect(plan.items.map((i) => i.part)).toEqual(["screw8", "nut", "screw8", "nut"]); // 3.2 mm + 3 mm nut needs 8
    // The screw's head sits on top (y = 3.2), its tip below; the nut is under the stack.
    const placed = [...parts];
    plan.items.forEach((it, i) => {
      const spec = it.part === "nut" ? catalog.nuts[0]!.hole : catalog.screws[0]!.shaft;
      placed.push({ key: `f${i}`, top: `f${i}`, part: it.part, role: it.part === "nut" ? "nut" : "screw", matrix: it.matrix, connectors: [transformConnector(spec, it.matrix)] });
    });
    const s0 = placed[2]!.connectors[0]!;
    const ends = [s0.start, endOf(s0, 1)].map((p) => +p.y.toFixed(6)).sort((x, y) => x - y);
    expect(ends).toEqual([-4.8, 3.2]);
    const n0 = placed[3]!.connectors[0]!;
    expect([n0.start, endOf(n0, 1)].map((p) => +p.y.toFixed(6)).sort((x, y) => x - y)).toEqual([-3, 0]);
    // Afterwards everything is one fastened, rigid group.
    const after = analyzeJoints(placed);
    expect(after.stacks.every((s) => s.fastened)).toBe(true);
    expect(after.components).toHaveLength(1);
    expect(after.turnable).toEqual([]);
  });

  it("turns the head the other way when the viewer is below", () => {
    const parts = [beam("a", 1, 0, 0), beam("b", 1, 0, 1.6)];
    const plan = planFastening(analyzeJoints(parts).stacks, new Map(parts.map((p) => [p.key, p])), catalog, v(0, -100, 0));
    const shaft = transformConnector(catalog.screws[0]!.shaft, plan.items[0]!.matrix);
    // Root (head side) at y = 0, tip up at 8.
    const ys = [shaft.start.y, endOf(shaft, 1).y].map((y) => +y.toFixed(6));
    expect(ys.sort((x, y) => x - y)).toEqual([0, 8]);
    expect(new THREE.Vector3().setFromMatrixPosition(plan.items[0]!.matrix).y).toBeLessThan(0.01);
  });

  it("uses a nut already at one end and needs no new one", () => {
    const parts = [beam("a", 1, 0, 0), beam("b", 1, 0, 1.6), nut("n", 0, 0)];
    // The nut spans y -3..0 under the stack.
    const g = analyzeJoints(parts);
    expect(g.stacks).toHaveLength(1);
    const plan = planFastening(g.stacks, new Map(parts.map((p) => [p.key, p])), catalog, v(0, -100, 0));
    expect(plan.items.map((i) => i.part)).toEqual(["screw8"]); // 6.2 mm with the nut
  });

  it("screws into a tapped hole without a nut, and explains what it cannot fasten", () => {
    const motor = beam("m", 1, 0, -6, "part", "hole_m3_tapped");
    motor.connectors[0]!.length = 6;
    motor.connectors[0]!.start.y = 0;
    const plate = beam("p", 1, 0, 0, "part", "hole_m3");
    const m3 = buildFastenCatalog([{ part: "m3x6", kind: "screw", name: "M3 Button Head Screw - 6mm", connectors: [conn("s", "shaft3", v(0, 0, 0), v(0, -1, 0), 6, v(0, 1.5, 0), 1.5)] }]);
    const parts = [motor, plate];
    const plan = planFastening(analyzeJoints(parts).stacks, new Map(parts.map((p) => [p.key, p])), m3, v(0, 100, 0));
    expect(plan.items.map((i) => i.part)).toEqual(["m3x6"]);
    // Two M3 plates and no M3 nut: left alone, with the reason.
    const two = [beam("p1", 1, 0, 0, "part", "hole_m3"), beam("p2", 1, 0, 1.6, "part", "hole_m3")];
    const none = planFastening(analyzeJoints(two).stacks, new Map(two.map((p) => [p.key, p])), m3, v(0, 100, 0));
    expect(none.items).toEqual([]);
    expect(none.skipped[0]!.reason).toMatch(/no M3 nut/);
  });
});
