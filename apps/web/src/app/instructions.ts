// Instruction steps of a model (ADR 0012): the automatic order from the joint
// graph, the stored arrangement, and what each step puts in.

import * as THREE from "three";
import { analyzeJoints } from "../editor/joints";
import { flatten, getAssembly, MAIN, type Model, type Step } from "../editor/model";
import { autoSteps, resolveSteps, type StepItem, submodelOrder } from "../editor/steps";
import type { Library } from "../library/library";
import { jointPartsOf } from "./checks";

const autoCache = new WeakMap<Model, Map<string, Promise<string[][]>>>();

/** The automatic steps of an assembly, worked out once per model version. */
export function computeAutoSteps(model: Model, assemblyId: string, library: Library): Promise<string[][]> {
  let byAssembly = autoCache.get(model);
  if (!byAssembly) autoCache.set(model, (byAssembly = new Map()));
  let p = byAssembly.get(assemblyId);
  if (!p) {
    p = (async () => {
      const assembly = getAssembly(model, assemblyId);
      const flat = flatten(model, assemblyId);
      const parts = await jointPartsOf(flat, library);
      const graph = analyzeJoints(parts);
      const topOf = new Map(parts.map((jp) => [jp.key, jp.top]));
      const roleOf = new Map(parts.map((jp) => [jp.key, jp.role]));
      const boxes = new Map<string, THREE.Box3>();
      for (const fp of flat) {
        const info = library.parts.get(fp.part);
        if (!info) continue;
        const b = new THREE.Box3(new THREE.Vector3(...info.bounds.min), new THREE.Vector3(...info.bounds.max)).applyMatrix4(fp.matrix);
        boxes.set(fp.top, (boxes.get(fp.top) ?? new THREE.Box3()).union(b));
      }
      const size = new THREE.Vector3();
      const items: StepItem[] = assembly.items.map((it) => {
        const box = boxes.get(it.id);
        const role = roleOf.get(it.id);
        box?.getSize(size);
        return {
          id: it.id,
          part: it.type === "part" ? it.part : it.submodel,
          role: it.type === "submodel" ? "submodel" : role === "screw" || role === "nut" || role === "spacer" ? "fastener" : "part",
          minY: box && !box.isEmpty() ? box.min.y : 0,
          volume: box && !box.isEmpty() ? size.x * size.y * size.z : 0,
        };
      });
      const contacts = [
        ...graph.joints.map((j) => [topOf.get(j.shaft.owner)!, topOf.get(j.hole.owner)!]),
        ...graph.stacks.map((st) => st.parts.map((k) => topOf.get(k)!)),
      ];
      return autoSteps(items, contacts);
    })();
    byAssembly.set(assemblyId, p);
  }
  return p;
}

export interface ResolvedSteps {
  steps: Step[];
  /** The steps were arranged by hand (stored in the model). */
  stored: boolean;
  /** Items added after arranging, put in the last step. */
  added: number;
}

/** The steps to show for an assembly: stored ones when arranged, otherwise automatic. */
export async function stepsOf(model: Model, assemblyId: string, library: Library): Promise<ResolvedSteps> {
  const assembly = getAssembly(model, assemblyId);
  const auto = assembly.steps?.length ? [] : await computeAutoSteps(model, assemblyId, library);
  return resolveSteps(assembly, () => auto);
}

/** Every assembly to print, in building order: submodels (deepest first), then the main model. */
export async function bookOf(model: Model, library: Library): Promise<{ assembly: string; name: string; steps: Step[] }[]> {
  const all = new Map<string, Step[]>();
  const load = async (id: string) => {
    if (!all.has(id)) all.set(id, (await stepsOf(model, id, library)).steps);
    return all.get(id)!;
  };
  // submodelOrder walks synchronously, so load every assembly first.
  await Promise.all([MAIN, ...model.submodels.map((s) => s.id)].map(load));
  const order = [...submodelOrder(model, MAIN, (id) => all.get(id) ?? []), MAIN];
  return order.map((id) => ({ assembly: id, name: id === MAIN ? model.name || "Main model" : getAssembly(model, id).name, steps: all.get(id)! }));
}

export interface CalloutEntry {
  /** Part id, or submodel id. */
  id: string;
  kind: "part" | "submodel";
  name: string;
  count: number;
}

/** The key of a callout entry in Step.parts. */
export const calloutKey = (c: Pick<CalloutEntry, "kind" | "id">) => (c.kind === "part" ? c.id : `sub:${c.id}`);

/** The callout as printed: with the counts typed in, without the entries left out. */
export const shownCallout = (entries: CalloutEntry[], step: Step): CalloutEntry[] =>
  entries.map((c) => ({ ...c, count: step.parts?.[calloutKey(c)] ?? c.count })).filter((c) => c.count > 0);

/** What a step puts in, counted by part (and by submodel). */
export function calloutOf(model: Model, assemblyId: string, step: Step, library: Library): CalloutEntry[] {
  const byId = new Map(getAssembly(model, assemblyId).items.map((it) => [it.id, it]));
  const out = new Map<string, CalloutEntry>();
  for (const id of step.items) {
    const it = byId.get(id);
    if (!it) continue;
    const key = it.type === "part" ? it.part : `sub:${it.submodel}`;
    const e = out.get(key);
    if (e) e.count++;
    else if (it.type === "part") out.set(key, { id: it.part, kind: "part", name: library.parts.get(it.part)?.name ?? it.part, count: 1 });
    else out.set(key, { id: it.submodel, kind: "submodel", name: model.submodels.find((s) => s.id === it.submodel)?.name ?? "Submodel", count: 1 });
  }
  return [...out.values()];
}

/** Items shown at a step: everything up to and including it. */
export function visibleAt(steps: Step[], index: number): Set<string> {
  const out = new Set<string>();
  steps.slice(0, index + 1).forEach((s) => s.items.forEach((id) => out.add(id)));
  return out;
}

export const DEFAULT_VIEW = new THREE.Vector3(1, 0.85, 1.15);

/** Does the reader have to turn the model before this step? Yes when the picture is taken from clearly elsewhere. */
export function turnsAt(steps: Step[], index: number): boolean {
  if (index < 0 || index >= steps.length) return false;
  const typed = steps[index]!.turn;
  if (typed !== undefined) return typed;
  if (index === 0) return false;
  const from = (s: Step) => (s.view ? new THREE.Vector3(...s.view) : DEFAULT_VIEW);
  return from(steps[index]!).angleTo(from(steps[index - 1]!)) > THREE.MathUtils.degToRad(60);
}
