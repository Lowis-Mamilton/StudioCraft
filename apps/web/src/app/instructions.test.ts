import { describe, expect, it } from "vitest";
import type { Step } from "../editor/model";
import { turnsAt } from "./instructions";

const step = (view?: [number, number, number]): Step => ({ items: ["x"], ...(view ? { view } : {}) }) as Step;

describe("turning the model between steps", () => {
  it("is asked for only when the picture comes from clearly elsewhere", () => {
    const steps = [step([1, 1, 1]), step([1, 1, 0.8]), step([-1, 1, -1]), step([-1, -1, -1])];
    expect(steps.map((_, i) => turnsAt(steps, i))).toEqual([false, false, true, true]);
    expect(turnsAt([step(), step()], 1)).toBe(false);
  });
});
