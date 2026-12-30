import { describe, expect, it } from "vitest";
import { packOf } from "./catalog";

describe("pack sizes", () => {
  it("uses the catalog's pack field and trusts its minimum", () => {
    expect(packOf({ pack: 100, moq: "1" })).toEqual({ pack: 100, moq: 1 });
    expect(packOf({ pack: "2", moq: 2 })).toEqual({ pack: 2, moq: 2 });
  });

  it("reads the Notes spec of catalogs without one, where a minimum equal to the pack was the pack size", () => {
    const notes = (Notes: string, moq = 1) => packOf({ moq, specs: { Notes } });
    expect(notes("100 pcs / pack", 100)).toEqual({ pack: 100, moq: 1 });
    expect(notes("Pack of 6")).toEqual({ pack: 6, moq: 1 });
    expect(notes("Pack of 4", 2)).toEqual({ pack: 4, moq: 2 });
    expect(notes("Sold as a set of 2")).toEqual({ pack: 2, moq: 1 });
    expect(notes("Pack of 2; includes 2 × screw 11-3205")).toEqual({ pack: 2, moq: 1 });
    expect(notes("Includes 4 × SCREWM3X2.3 screws")).toEqual({ pack: 1, moq: 1 });
    expect(notes("Single unit", 2)).toEqual({ pack: 1, moq: 2 });
    expect(packOf({})).toEqual({ pack: 1, moq: 1 });
  });
});
