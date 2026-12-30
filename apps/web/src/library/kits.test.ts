import { describe, expect, it } from "vitest";
import { type Kit, kitUsage, overLimit, setOwnCount } from "./kits";

const kit = { id: "box", name: "Box", product: "X", parts: [{ part: "a", qty: 4 }, { part: "b", qty: null }] } as unknown as Kit;
const over = () => [...kitUsage(kit, ["a", "a", "b", "b", "b"]).values()].filter(overLimit).map((u) => u.part);

describe("own set quantities", () => {
  it("replace the set's quantity, fill in an unknown one, and can be taken back", () => {
    expect(over()).toEqual([]);
    setOwnCount("box", "b", 2);
    expect(over()).toEqual(["b"]);
    setOwnCount("box", "a", 1);
    expect(over()).toEqual(["a", "b"]);
    setOwnCount("other", "a", 9);
    setOwnCount("box", "a", null);
    expect(over()).toEqual(["b"]);
    setOwnCount("box", "b", null);
    expect(over()).toEqual([]);
  });
});
