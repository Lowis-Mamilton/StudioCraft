import { describe, expect, it } from "vitest";
import { buildBom, cartHash } from "./bom";

const info = (part: string, product: string | null) =>
  ({
    "01-0009": { name: "L Shaped Beam - 9 Hole", category: "L SHAPED BEAM", price: 240, pack: 6, moq: 1 },
    "11-4108": { name: "M4 Button Head Screw - 8mm", category: "SCREW", price: 400, pack: 100, moq: 1 },
    "07-0008-L": { name: "TT motor shared bracket", category: "BRACKET", price: 150, moq: 1 },
    "07-0008-R": { name: "TT motor shared bracket", category: "BRACKET", price: 150, moq: 1 },
    "MA-000 V1": { name: "MATRIX R4 Controller Set", category: "CONTROLLER", price: 0, moq: 1 },
  })[product === "MA-000 V1" ? product : part] ?? { name: part, category: "Not in store" };

describe("bill of materials", () => {
  const parts = [
    { part: "01-0009", product: "01-0009" },
    { part: "01-0009", product: "01-0009" },
    { part: "11-4108", product: "11-4108" },
    { part: "11-4108", product: "11-4108" },
    { part: "07-0008-L", product: "07-0008" },
    { part: "07-0008-R", product: "07-0008" },
    { part: "07-0008-L", product: "07-0008" },
    { part: "MA000", product: "MA-000 V1" },
    { part: "Tire", product: null },
  ];
  const bom = buildBom(parts, info);

  it("counts pieces by product, orders whole packs, and keeps parts without a product apart", () => {
    expect(bom.pieces).toBe(9);
    expect(bom.rows.map((r) => [r.key, r.qty, r.orderQty, r.subtotal])).toEqual([
      ["01-0009", 2, 1, 240], // a pack of 6
      ["07-0008", 3, 2, 300], // two left, one right: two sets
      ["11-4108", 2, 1, 400], // a pack of 100
      ["MA-000 V1", 1, 1, null], // price on request
      ["Tire", 1, 1, null],
    ]);
    expect(bom.total).toBe(940);
    expect(bom.unpriced).toBe(1);
  });

  it("links to the store cart with the packs to order", () => {
    expect(cartHash(bom)).toBe("#cart/01-0009:1,07-0008:2,11-4108:1,MA-000%20V1:1");
  });

  const packs = (used: Record<string, number>, pack: number, moq = 1) =>
    buildBom(
      Object.entries(used).flatMap(([part, n]) => Array.from({ length: n }, () => ({ part, product: "P" }))),
      () => ({ name: "", category: "", price: 1, pack, moq }),
    ).rows[0]!.orderQty;

  it("rounds up to whole packs and keeps the store's minimum", () => {
    expect(packs({ A: 100 }, 100)).toBe(1);
    expect(packs({ A: 101 }, 100)).toBe(2);
    expect(packs({ A: 1 }, 4, 2)).toBe(2);
  });

  it("shares a set between left and right files, and adds up variants of one piece", () => {
    expect(packs({ "W-L": 2, "W-R": 2 }, 4)).toBe(1);
    expect(packs({ "W-L": 3, "W-R": 1 }, 4)).toBe(2);
    expect(packs({ "Wheel-no-screw": 1, Wheel: 1 }, 2)).toBe(1);
    expect(packs({ "Wheel-no-screw": 1, Wheel: 1 }, 1)).toBe(2);
  });
});
