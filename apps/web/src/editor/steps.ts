// Building steps for the instructions (ADR 0012). Pure, so it is unit-tested:
// the automatic order works on item ids, heights and which items touch.

import { type Assembly, getAssembly, type Model, type Step } from "./model";

export type StepRole = "part" | "fastener" | "submodel";

export interface StepItem {
  id: string;
  /** Part id, or the submodel id for a submodel instance. */
  part: string;
  role: StepRole;
  /** Lowest point (world Y, mm): building goes bottom up. */
  minY: number;
  /** Box volume, to start from the biggest of the lowest parts. */
  volume: number;
}

/** Most parts of the same kind put in at once (four wheels, two side plates). */
const SAME_PER_STEP = 4;

/**
 * Orders an assembly into steps. `contacts` are groups of items that are
 * joined (a shaft in a hole, the parts of a hole stack). Each step adds one
 * structural part (or up to four of the same kind that fit on at the same
 * time) and the screws, nuts and spacers that hold it to what is built.
 */
export function autoSteps(items: StepItem[], contacts: string[][]): string[][] {
  const byId = new Map(items.map((it) => [it.id, it]));
  const structural = items.filter((it) => it.role !== "fastener");
  const neighbours = new Map<string, Set<string>>(structural.map((it) => [it.id, new Set()]));
  const groupsOf = new Map<string, string[][]>();
  for (const g of contacts) {
    const members = [...new Set(g)].filter((id) => byId.has(id));
    for (const id of members) {
      if (!groupsOf.has(id)) groupsOf.set(id, []);
      groupsOf.get(id)!.push(members);
    }
    const solid = members.filter((id) => neighbours.has(id));
    for (const a of solid) for (const b of solid) if (a !== b) neighbours.get(a)!.add(b);
  }
  // Fasteners joined to fasteners (a nut on a screw) reach the parts through them.
  const reach = new Map<string, Set<string>>();
  const partsReached = (id: string) => {
    let r = reach.get(id);
    if (r) return r;
    r = new Set();
    reach.set(id, r);
    const seen = new Set([id]);
    const queue = [id];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const g of groupsOf.get(cur) ?? [])
        for (const other of g) {
          if (seen.has(other)) continue;
          seen.add(other);
          if (neighbours.has(other)) r.add(other);
          else queue.push(other);
        }
    }
    return r;
  };

  const order = (a: StepItem, b: StepItem) => a.minY - b.minY || b.volume - a.volume || items.indexOf(a) - items.indexOf(b);
  const built = new Set<string>();
  const steps: string[][] = [];
  const stepOf = new Map<string, number>();
  const frontier = () => structural.filter((it) => !built.has(it.id) && [...neighbours.get(it.id)!].some((n) => built.has(n)));
  while (built.size < structural.length) {
    const open = frontier();
    const pool = open.length ? open : structural.filter((it) => !built.has(it.id));
    const first = [...pool].sort(order)[0]!;
    const same = pool.filter((it) => it !== first && it.part === first.part && Math.abs(it.minY - first.minY) < 1).sort(order).slice(0, SAME_PER_STEP - 1);
    const step = [first, ...same].map((it) => it.id);
    for (const id of step) {
      built.add(id);
      stepOf.set(id, steps.length);
    }
    steps.push(step);
  }

  // Each fastener goes in once every part it holds is there.
  const loose: string[] = [];
  for (const it of items) {
    if (it.role !== "fastener") continue;
    const held = [...partsReached(it.id)];
    if (!held.length) {
      loose.push(it.id);
      continue;
    }
    steps[Math.max(...held.map((id) => stepOf.get(id)!))]!.push(it.id);
  }
  if (loose.length) steps.push(loose);
  return steps;
}

/**
 * The steps to show: the stored ones without deleted items, then any items
 * added afterwards as a last step. Without stored steps, `auto()` decides.
 */
export function resolveSteps(assembly: Assembly, auto: () => string[][]): { steps: Step[]; stored: boolean; added: number } {
  const ids = new Set(assembly.items.map((it) => it.id));
  if (!assembly.steps?.length) return { steps: auto().map((items) => ({ items })), stored: false, added: 0 };
  const placed = new Set<string>();
  const steps: Step[] = [];
  for (const s of assembly.steps) {
    const items = s.items.filter((id) => ids.has(id) && !placed.has(id));
    items.forEach((id) => placed.add(id));
    if (items.length) steps.push({ ...s, items });
  }
  const added = assembly.items.filter((it) => !placed.has(it.id)).map((it) => it.id);
  if (added.length) steps.push({ items: added });
  return { steps, stored: true, added: added.length };
}

// ---- Edits on the step list (all return a new list) -----------------------

/** A step whose items changed: counts typed over the old ones no longer apply. */
const changed = (s: Step, items: string[]): Step => {
  const { parts: _stale, ...rest } = s;
  return { ...rest, items };
};

export function mergeWithPrevious(steps: Step[], index: number): Step[] {
  if (index <= 0 || index >= steps.length) return steps;
  const out = steps.slice();
  out.splice(index - 1, 2, changed(steps[index - 1]!, [...steps[index - 1]!.items, ...steps[index]!.items]));
  return out;
}

/** Moves the chosen items of a step into a new step right after it. */
export function splitStep(steps: Step[], index: number, chosen: ReadonlySet<string>): Step[] {
  const s = steps[index];
  if (!s) return steps;
  const moved = s.items.filter((id) => chosen.has(id));
  const kept = s.items.filter((id) => !chosen.has(id));
  if (!moved.length || !kept.length) return steps;
  const out = steps.slice();
  out.splice(index, 1, changed(s, kept), { items: moved, ...(s.view ? { view: s.view } : {}) });
  return out;
}

/** Moves the chosen items of a step to the step before (-1) or after (+1); empty steps go away. */
export function moveItems(steps: Step[], index: number, chosen: ReadonlySet<string>, dir: -1 | 1): Step[] {
  return moveItemsTo(steps, index, chosen, index + dir);
}

/** Moves the chosen items of a step into any other step; empty steps go away. */
export function moveItemsTo(steps: Step[], index: number, chosen: ReadonlySet<string>, target: number): Step[] {
  const s = steps[index];
  const t = steps[target];
  if (!s || !t || target === index) return steps;
  const moved = s.items.filter((id) => chosen.has(id));
  if (!moved.length) return steps;
  const out = steps.slice();
  out[index] = changed(s, s.items.filter((id) => !chosen.has(id)));
  out[target] = changed(t, target < index ? [...t.items, ...moved] : [...moved, ...t.items]);
  return out.filter((st) => st.items.length);
}

/** Swaps a step with the one before (-1) or after (+1). */
export function moveStep(steps: Step[], index: number, dir: -1 | 1): Step[] {
  const a = steps[index];
  const b = steps[index + dir];
  if (!a || !b) return steps;
  const out = steps.slice();
  out[index] = b;
  out[index + dir] = a;
  return out;
}

/** The printed step numbers: counting on from the last one typed in. */
export function numbersOf(steps: Step[]): number[] {
  let n = 0;
  return steps.map((s) => (n = s.number ?? n + 1));
}

/** Submodels used by an assembly, deepest first, each once: the order they are built in. */
export function submodelOrder(model: Model, assemblyId: string, steps: (id: string) => Step[]): string[] {
  const out: string[] = [];
  const visit = (id: string, path: string[]) => {
    let assembly: Assembly;
    try {
      assembly = getAssembly(model, id);
    } catch {
      return;
    }
    const byId = new Map(assembly.items.map((it) => [it.id, it]));
    for (const st of steps(id))
      for (const itemId of st.items) {
        const it = byId.get(itemId);
        if (it?.type !== "submodel" || path.includes(it.submodel) || out.includes(it.submodel)) continue;
        visit(it.submodel, [...path, it.submodel]);
        out.push(it.submodel);
      }
  };
  visit(assemblyId, [assemblyId]);
  return out;
}
