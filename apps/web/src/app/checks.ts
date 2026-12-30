// Model checks and one-click fastening (ADR 0010), run on the edited
// assembly a moment after each change: the joint graph first (quick), then
// collisions in time slices. Results feed the Checks panel and its badge.

import * as THREE from "three";
import { findCollisions } from "../editor/collide";
import { buildFastenCatalog, type FastenPlan, planFastening } from "../editor/fasten";
import { analyzeJoints, type JointGraph, type JointPart, type PartRole } from "../editor/joints";
import { addItems, flatten, type FlatPart, type Item, uid } from "../editor/model";
import type { SnapConnector } from "../editor/snap";
import type { EditorStore } from "../editor/store";
import { kitUsage, overLimit } from "../library/kits";
import { connectorsOf, ensureConnectors, type Library, type LibraryPart } from "../library/library";
import { type Viewport, worldConnector } from "../viewport/Viewport";

export type IssueKind = "collision" | "floating" | "turn" | "unfastened" | "duplicate" | "kit";

export interface Issue {
  id: string;
  kind: IssueKind;
  text: string;
  /** Items of the edited assembly to select when the issue is clicked. */
  tops: string[];
}

export interface ChecksState {
  /** Joint checks are being computed. */
  running: boolean;
  /** Collisions are still being searched. */
  colliding: boolean;
  issues: Issue[];
  /** Hole stacks waiting for a screw. */
  unfastened: number;
  /** How long the last run took (ms), for benchmarks. */
  timing?: { connectors: number; joints: number; collisions: number };
}

/** Role of a part in joints, from its store category (or its code when the catalog is offline). */
/** Part instances with their role and world connectors, for the joint graph. */
export async function jointPartsOf(flat: FlatPart[], library: Library): Promise<JointPart[]> {
  await ensureConnectors(flat.map((p) => p.part));
  return flat.map((p) => {
    const info = library.parts.get(p.part);
    const center = centerOf(info);
    return {
      key: p.key,
      top: p.top,
      part: p.part,
      role: roleOf(info, p.part),
      matrix: p.matrix,
      connectors: connectorsOf(p.part).map((c) => worldConnector(c, center, p.matrix)),
    };
  });
}

export function roleOf(p: LibraryPart | undefined, id: string): PartRole {
  const cat = p?.category ?? "";
  const name = p?.name ?? "";
  if (cat === "SCREW") return "screw";
  if (cat === "NUT") return "nut";
  if (cat === "WASHER & SPACER") return /standoff/i.test(name) ? "standoff" : "spacer";
  if (cat && cat !== "Other") return "part";
  if (/^11-(3[1-6]|41|46)/.test(id)) return "screw";
  if (/^11-(45|6|7)/.test(id)) return "nut";
  if (/^09-/.test(id)) return "standoff";
  if (/^(13-000[45]|11-44)/.test(id)) return "spacer";
  return "part";
}

const centerOf = (p: LibraryPart | undefined) =>
  p ? new THREE.Vector3(...p.bounds.min).add(new THREE.Vector3(...p.bounds.max)).multiplyScalar(0.5) : new THREE.Vector3();

export class Checker {
  private state: ChecksState = { running: false, colliding: false, issues: [], unfastened: 0 };
  private listeners = new Set<() => void>();
  private timer = 0;
  private abort: AbortController | null = null;
  private lastModel: unknown = null;
  private lastEditing = "";
  private unsubscribe: () => void;

  constructor(
    private store: EditorStore,
    private library: Library,
    private view: Viewport,
  ) {
    this.unsubscribe = store.subscribe(() => {
      const s = store.get();
      if (s.model === this.lastModel && s.editing === this.lastEditing) return;
      this.lastModel = s.model;
      this.lastEditing = s.editing;
      this.abort?.abort();
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.run(), 400);
    });
  }

  dispose() {
    this.unsubscribe();
    this.abort?.abort();
    clearTimeout(this.timer);
  }

  get = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(patch: Partial<ChecksState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  private jointParts = (flat: FlatPart[]) => jointPartsOf(flat, this.library);

  /** Runs every check now; resolves when the joint checks are done (collisions go on). */
  async run(): Promise<void> {
    clearTimeout(this.timer);
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    const s = this.store.get();
    const flat = flatten(s.model, s.editing);
    this.set({ running: true });
    const t0 = performance.now();
    const parts = await this.jointParts(flat);
    if (abort.signal.aborted) return;
    const ta = performance.now();
    const graph = analyzeJoints(parts);
    const t1 = performance.now();
    const base = [...this.kitIssues(), ...this.issuesOf(graph, parts)];
    this.set({ running: false, colliding: true, issues: base, unfastened: graph.stacks.filter((st) => !st.fastened).length });

    const joined = new Set(graph.joints.map((j) => [j.shaft.owner, j.hole.owner].sort().join("|")));
    const topOf = new Map(parts.map((p) => [p.key, p.top]));
    const nameOf = (k: string) => this.nameOf(parts.find((p) => p.key === k)?.part ?? k);
    const pairs = await findCollisions(
      flat.map((p) => ({ key: p.key, part: p.part, matrix: p.matrix })),
      (part) => this.view.meshOf(part),
      (a, b) => joined.has([a, b].sort().join("|")),
      abort.signal,
    );
    if (abort.signal.aborted) return;
    const collisions: Issue[] = pairs.map(([a, b]) => ({
      id: `c:${a}|${b}`,
      kind: "collision",
      text: `${nameOf(a)} runs into ${nameOf(b)}`,
      tops: [...new Set([topOf.get(a)!, topOf.get(b)!])],
    }));
    this.set({ colliding: false, issues: [...collisions, ...base], timing: { connectors: ta - t0, joints: t1 - ta, collisions: performance.now() - t1 } });
  }

  /** Parts beyond the chosen kit: not in it, or more than it has. Counted over the whole model. */
  private kitIssues(): Issue[] {
    const s = this.store.get();
    const kit = s.model.kit ? this.library.kits.find((k) => k.id === s.model.kit) : undefined;
    if (!kit) return [];
    const here = flatten(s.model, s.editing);
    const used = flatten(s.model, "main").map((p) => p.part);
    const out: Issue[] = [];
    for (const u of kitUsage(kit, used).values()) {
      if (u.qty !== 0 && !overLimit(u)) continue;
      const text = u.qty === 0 ? `${this.nameOf(u.part)} is not in ${kit.name}${u.used > 1 ? ` (${u.used} used)` : ""}` : `${this.nameOf(u.part)}: ${u.used} used, ${kit.name} has ${u.qty}`;
      out.push({ id: `k:${u.part}`, kind: "kit", text, tops: [...new Set(here.filter((p) => p.part === u.part).map((p) => p.top))] });
    }
    return out;
  }

  private nameOf(part: string) {
    return this.library.parts.get(part)?.name ?? part;
  }

  private issuesOf(graph: JointGraph, parts: JointPart[]): Issue[] {
    const byKey = new Map(parts.map((p) => [p.key, p]));
    const tops = (keys: string[]) => [...new Set(keys.map((k) => byKey.get(k)!.top))];
    const name = (k: string) => this.nameOf(byKey.get(k)!.part);
    const issues: Issue[] = [];
    // Everything but the biggest group of joined parts is not attached to the model.
    if (parts.length > 1) {
      for (const group of graph.components.slice(1)) {
        issues.push({
          id: `f:${group[0]}`,
          kind: "floating",
          text: group.length === 1 ? `${name(group[0]!)} is not attached` : `${group.length} parts not attached to the rest (${name(group[0]!)}, …)`,
          tops: tops(group),
        });
      }
    }
    for (const keys of graph.turnable) {
      issues.push({
        id: `t:${keys.join("|")}`,
        kind: "turn",
        text: keys.length === 2 ? `${name(keys[0]!)} and ${name(keys[1]!)} are held by one screw: they can turn` : `${name(keys[0]!)} is held by one screw: it can turn`,
        tops: tops(keys),
      });
    }
    // Open stacks between the same parts make one row.
    const open = new Map<string, { parts: string[]; count: number }>();
    for (const st of graph.stacks) {
      if (st.fastened) continue;
      const sig = [...st.parts].sort().join("|");
      const row = open.get(sig);
      if (row) row.count++;
      else open.set(sig, { parts: st.parts, count: 1 });
    }
    for (const [sig, row] of open) {
      issues.push({
        id: `u:${sig}`,
        kind: "unfastened",
        text: `${row.count === 1 ? "1 hole" : `${row.count} holes`} without a screw: ${row.parts.map(name).join(" + ")}`,
        tops: tops(row.parts),
      });
    }
    for (const keys of graph.duplicates) {
      issues.push({ id: `d:${keys.join("|")}`, kind: "duplicate", text: `${keys.length}× ${name(keys[0]!)} in the same place`, tops: tops(keys) });
    }
    return issues;
  }

  /**
   * Screws and nuts for every hole stack without a screw, or only those of the
   * selected items. Adds them as one undoable edit.
   */
  async fasten(eye: THREE.Vector3): Promise<FastenPlan & { screws: number; nuts: number }> {
    const s = this.store.get();
    const flat = flatten(s.model, s.editing);
    const parts = await this.jointParts(flat);
    const graph = analyzeJoints(parts);
    const selected = s.selection;
    const stacks = graph.stacks.filter((st) => !st.fastened && (selected.size === 0 || st.parts.some((k) => selected.has(parts.find((p) => p.key === k)!.top))));
    const all = [...this.library.parts.values()].filter((p) => {
      const role = roleOf(p, p.id);
      return role === "screw" || role === "nut";
    });
    // Kit mode (ADR 0011): use the kit's own screws and nuts when it has any.
    const kit = s.model.kit ? this.library.kits.find((k) => k.id === s.model.kit) : undefined;
    const inKit = kit ? all.filter((p) => kit.parts.some((k) => k.part === p.id)) : [];
    const fasteners = inKit.some((p) => roleOf(p, p.id) === "screw") ? inKit : all;
    await ensureConnectors(fasteners.map((p) => p.id));
    const catalog = buildFastenCatalog(
      fasteners.map((p) => ({
        part: p.id,
        kind: roleOf(p, p.id) as "screw" | "nut",
        // Set screws have no head; their codes tell them apart when the catalog is offline.
        name: /^11-3[24]/.test(p.id) ? `${p.name} set screw` : p.name,
        connectors: connectorsOf(p.id).map((c): SnapConnector => worldConnector(c, centerOf(p), new THREE.Matrix4())),
      })),
    );
    const plan = planFastening(stacks, new Map(parts.map((p) => [p.key, p])), catalog, eye);
    const items: Item[] = plan.items.map((it) => ({
      id: uid("i"),
      type: "part",
      part: it.part,
      product: this.library.parts.get(it.part)?.productCode ?? null,
      matrix: it.matrix.elements.slice(),
    }));
    if (items.length) this.store.edit((m) => addItems(m, s.editing, items), s.selection);
    const nuts = plan.items.filter((it) => roleOf(this.library.parts.get(it.part), it.part) === "nut").length;
    return { ...plan, screws: plan.items.length - nuts, nuts };
  }
}
