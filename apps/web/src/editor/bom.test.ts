import { describe, expect, it } from "vitest";
import { buildBom, cartHash } from "./bom";

const info = (part: string, product: string | null) =>
  ({
    "01-0009": { name: "L Shaped Beam - 9 Hole", category: "L SHAPED BEAM", price: 240, moq: 1 },
    "11-4108": { name: "M4 Button Head Screw - 8mm", category: "SCREW", price: 400, moq: 100 },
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

  it("counts by product, orders at least the minimum, and keeps parts without a product apart", () => {
    expect(bom.pieces).toBe(9);
    expect(bom.rows.map((r) => [r.key, r.qty, r.orderQty, r.subtotal])).toEqual([
      ["01-0009", 2, 2, 480],
      ["07-0008", 2, 2, 300], // two left, one right: two sets
      ["11-4108", 2, 100, 40000],
      ["MA-000 V1", 1, 1, null], // price on request
      ["Tire", 1, 1, null],
    ]);
    expect(bom.total).toBe(40780);
    expect(bom.unpriced).toBe(1);
  });

  it("links to the store cart with the order quantities", () => {
    expect(cartHash(bom)).toBe("#cart/01-0009:2,07-0008:2,11-4108:100,MA-000%20V1:1");
  });
});
