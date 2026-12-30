import { describe, expect, it } from "vitest";
import { lowDetailParts } from "./detail";

const parts = new Map([
  ["beam", { category: "L SHAPED BEAM", triangles: 10_000 }],
  ["screw", { category: "SCREW", triangles: 25_000 }],
  ["nut", { category: "NUT", triangles: 6_000 }],
]);

describe("lowDetailParts", () => {
  it("keeps full detail while the model fits the budget", () => {
    expect(lowDetailParts(new Map([["beam", 10], ["screw", 20]]), parts, 1_000_000).size).toBe(0);
  });

  it("simplifies screws and nuts first", () => {
    // 100 beams (1 M) + 100 screws (2.5 M) + 100 nuts (0.6 M) = 4.1 M; fasteners at LOD bring it under 3 M.
    const low = lowDetailParts(new Map([["beam", 100], ["screw", 100], ["nut", 100]]), parts, 3_000_000);
    expect([...low].sort()).toEqual(["nut", "screw"]);
  });

  it("simplifies everything when fasteners alone are not enough", () => {
    const low = lowDetailParts(new Map([["beam", 400], ["screw", 100]]), parts, 3_000_000);
    expect([...low].sort()).toEqual(["beam", "screw"]);
  });

  it("ignores parts missing from the library", () => {
    expect(lowDetailParts(new Map([["unknown", 1000]]), parts, 10).size).toBe(0);
  });
});
