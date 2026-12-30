import { describe, expect, it } from "vitest";
import { emptyModel, type Model } from "./model";
import { autoSteps, mergeWithPrevious, moveItems, resolveSteps, splitStep, submodelOrder, type StepItem } from "./steps";

const part = (id: string, minY: number, p = id, volume = 1000): StepItem => ({ id, part: p, role: "part", minY, volume });
const fastener = (id: string, p = "screw"): StepItem => ({ id, part: p, role: "fastener", minY: 0, volume: 1 });

describe("automatic steps", () => {
  it("builds bottom up through joined parts, with each part's screws and nuts", () => {
    // base plate, two identical side beams on it, a top beam on the sides
    const items = [part("top", 40), part("left", 4, "beam"), part("base", 0, "plate", 9000), part("right", 4, "beam"), fastener("s1"), fastener("n1", "nut"), fastener("s2"), fastener("s3")];
    const contacts = [
      ["base", "left", "s1"],
      ["s1", "n1"],
      ["base", "right", "s2"],
      ["left", "top", "right", "s3"],
    ];
    expect(autoSteps(items, contacts)).toEqual([["base"], ["left", "right", "s1", "n1", "s2"], ["top", "s3"]]);
  });

  it("goes on with the lowest part when nothing touches what is built, and puts loose fasteners last", () => {
    const items = [part("a", 10), part("b", 0), fastener("s")];
    expect(autoSteps(items, [])).toEqual([["b"], ["a"], ["s"]]);
  });

  it("puts at most four of the same part in one step", () => {
    const items = [part("base", 0, "plate", 9000), ...[1, 2, 3, 4, 5].map((i) => part(`w${i}`, 5, "wheel"))];
    const contacts = [1, 2, 3, 4, 5].map((i) => ["base", `w${i}`]);
    expect(autoSteps(items, contacts)).toEqual([["base"], ["w1", "w2", "w3", "w4"], ["w5"]]);
  });
});

describe("arranged steps", () => {
  const model: Model = emptyModel();
  const ids = ["a", "b", "c", "d"];
  model.main.items = ids.map((id) => ({ type: "part" as const, id, part: "p", product: null, matrix: [] }));

  it("drops deleted items and puts new ones in a last step", () => {
    const main = { ...model.main, steps: [{ items: ["a", "x"] }, { items: ["b"] }] };
    expect(resolveSteps(main, () => [])).toEqual({ steps: [{ items: ["a"] }, { items: ["b"] }, { items: ["c", "d"] }], stored: true, added: 2 });
    expect(resolveSteps(model.main, () => [["a", "b", "c", "d"]]).stored).toBe(false);
  });

  it("merges, splits and moves items between steps", () => {
    const steps = [{ items: ["a"] }, { items: ["b", "c"] }, { items: ["d"] }];
    expect(mergeWithPrevious(steps, 1)).toEqual([{ items: ["a", "b", "c"] }, { items: ["d"] }]);
    expect(splitStep(steps, 1, new Set(["c"]))).toEqual([{ items: ["a"] }, { items: ["b"] }, { items: ["c"], view: undefined }, { items: ["d"] }]);
    expect(moveItems(steps, 2, new Set(["d"]), -1)).toEqual([{ items: ["a"] }, { items: ["b", "c", "d"] }]);
    expect(moveItems(steps, 1, new Set(["b"]), 1)).toEqual([{ items: ["a"] }, { items: ["c"] }, { items: ["b", "d"] }]);
  });

  it("lists submodels deepest first, each once", () => {
    const m: Model = emptyModel();
    m.submodels = [
      { id: "arm", name: "Arm", groups: [], items: [{ type: "submodel", id: "i3", submodel: "hand", matrix: [] }] },
      { id: "hand", name: "Hand", groups: [], items: [] },
    ];
    m.main.items = [
      { type: "submodel", id: "i1", submodel: "arm", matrix: [] },
      { type: "submodel", id: "i2", submodel: "arm", matrix: [] },
    ];
    const steps = (id: string) => (id === "main" ? [{ items: ["i1", "i2"] }] : id === "arm" ? [{ items: ["i3"] }] : []);
    expect(submodelOrder(m, "main", steps)).toEqual(["hand", "arm"]);
  });
});
