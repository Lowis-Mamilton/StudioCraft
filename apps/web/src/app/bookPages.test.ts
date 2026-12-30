import { describe, expect, it } from "vitest";
import type { Booklet, Step } from "../editor/model";
import { moveItemsTo, moveStep, numbersOf } from "../editor/steps";
import { type BookInput, layoutBook, type Page, PAPERS, wrap } from "./bookPages";

const measure = (t: string, pt: number) => t.length * pt * 0.18;
const entry = (id: string, count = 1) => ({ id, kind: "part" as const, name: id, count, code: id });
const input = (steps: Partial<Step>[], booklet: Booklet = {}): BookInput => ({
  title: "Rover",
  pieces: 9,
  date: "2026-12-30",
  booklet,
  parts: [{ part: "a", code: "a", n: 9 }],
  sections: [{ assembly: "main", name: "Rover", main: true, steps: steps.map((s, i) => ({ step: { items: ["x"], ...s }, number: numbersOf(steps as Step[])[i]!, callout: [entry("a", 2)], turn: false })) }],
  measure,
});
const texts = (p: Page) => p.els.flatMap((e) => (e.type === "text" ? [e.text] : []));

describe("printed instructions", () => {
  it("are landscape: cover, parts, then the steps side by side, all inside the paper", () => {
    const pages = layoutBook(input([{}, {}, {}]));
    expect(pages.map((p) => p.kind)).toEqual(["cover", "parts", "steps", "steps"]);
    expect(PAPERS.a4.w).toBeGreaterThan(PAPERS.a4.h);
    const shots = pages[2]!.els.filter((e) => e.type === "image" && e.handle === "picture") as { x: number; y: number; w: number; h: number }[];
    expect(shots).toHaveLength(2);
    expect(shots[0]!.y).toBe(shots[1]!.y);
    expect(shots[0]!.x + shots[0]!.w).toBeLessThan(shots[1]!.x);
    for (const e of pages.flatMap((p) => p.els)) if (e.type !== "text") expect(e.x >= 0 && e.y >= 0 && e.x + e.w <= 297 && e.y + e.h <= 210).toBe(true);
    expect(texts(pages[3]!)).toContain("Rover, page 4 of 4");
  });

  it("follow the settings", () => {
    const pages = layoutBook(input([{}, {}, {}, {}, {}], { cover: false, partsList: false, perPage: 4, title: "My robot" }));
    expect(pages.map((p) => p.kind)).toEqual(["steps", "steps"]);
    expect(texts(pages[1]!)).toContain("My robot, page 2 of 2");
  });

  it("print typed numbers, notes and dragged boxes, which cannot leave the paper", () => {
    const page = layoutBook(input([{ number: 10, note: "Tighten by hand first", move: { parts: [-900, 30] } }, {}], { cover: false, partsList: false }))[0]!;
    expect(texts(page)).toEqual(expect.arrayContaining(["10", "11", "Tighten by hand first"]));
    const box = page.els.find((e) => e.type === "box" && e.handle === "parts") as { x: number; y: number };
    expect(box).toMatchObject({ x: 3, y: 42 });
  });

  it("wrap Chinese between characters", () => {
    expect(wrap("先鎖上兩顆螺絲", 3, (t) => t.length)).toEqual(["先鎖上", "兩顆螺", "絲"]);
    expect(wrap("one two three", 7, (t) => t.length)).toEqual(["one two", "three"]);
  });
});

describe("editing steps", () => {
  const steps: Step[] = [{ items: ["a"] }, { items: ["b", "c"], parts: { p: 5 } }, { items: ["d"], number: 7 }];
  it("moves parts to any step, forgetting counts typed for the old contents", () => {
    expect(moveItemsTo(steps, 1, new Set(["b"]), 0)).toEqual([{ items: ["a", "b"] }, { items: ["c"] }, steps[2]]);
    expect(moveItemsTo(steps, 0, new Set(["a"]), 2)).toEqual([steps[1], { items: ["a", "d"], number: 7 }]);
  });
  it("reorders and numbers steps", () => {
    expect(moveStep(steps, 1, -1).map((s) => s.items[0])).toEqual(["b", "a", "d"]);
    expect(numbersOf([...steps, { items: ["e"] }])).toEqual([1, 2, 7, 8]);
  });
});
