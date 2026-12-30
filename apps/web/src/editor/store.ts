// Editor state: the model with undo/redo snapshots (ADR 0007) and the view
// state that is neither undone nor saved (selection, isolation, edited
// assembly, tool). React reads it with useSyncExternalStore; the viewport
// subscribes directly.

import { useSyncExternalStore } from "react";
import { emptyModel, expandGroups, getAssembly, MAIN, type Model } from "./model";

export type Tool = "select" | "move" | "rotate";

export interface EditorState {
  model: Model;
  canUndo: boolean;
  canRedo: boolean;
  /** Changed since the last save to a file. */
  dirty: boolean;
  fileName: string | null;
  /** Assembly being edited: "main" or a submodel id. */
  editing: string;
  /** Item ids of the edited assembly. */
  selection: ReadonlySet<string>;
  /** When set, only these items are drawn. */
  isolate: ReadonlySet<string> | null;
  tool: Tool;
  spinStep: number;
  /** Touch mode: one-finger drags on empty space draw a selection box instead of orbiting. */
  boxMode: boolean;
}

const MAX_UNDO = 200;
const EMPTY: ReadonlySet<string> = new Set();

export class EditorStore {
  private past: Model[] = [];
  private future: Model[] = [];
  private state: EditorState;
  private listeners = new Set<() => void>();

  constructor(model: Model = emptyModel()) {
    this.state = { model, canUndo: false, canRedo: false, dirty: false, fileName: null, editing: MAIN, selection: EMPTY, isolate: null, tool: "select", spinStep: 90, boxMode: false };
  }

  get = () => this.state;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private set(patch: Partial<EditorState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  /** Applies an edit as one undo step. Returns false when nothing changed. */
  edit(fn: (m: Model) => Model, select?: Iterable<string>): boolean {
    const next = fn(this.state.model);
    if (next === this.state.model) return false;
    this.past.push(this.state.model);
    if (this.past.length > MAX_UNDO) this.past.shift();
    this.future = [];
    this.set({ model: next, canUndo: true, canRedo: false, dirty: true, ...this.validView(next, select) });
    return true;
  }

  undo = () => {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.state.model);
    this.set({ model: prev, canUndo: this.past.length > 0, canRedo: true, dirty: true, ...this.validView(prev) });
  };

  redo = () => {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.state.model);
    this.set({ model: next, canUndo: true, canRedo: this.future.length > 0, dirty: true, ...this.validView(next) });
  };

  /** Replaces the document (new, open, restore): history starts over. */
  load(model: Model, fileName: string | null, dirty = false) {
    this.past = [];
    this.future = [];
    this.set({ model, fileName, dirty, canUndo: false, canRedo: false, editing: MAIN, selection: EMPTY, isolate: null });
  }

  markSaved(fileName: string | null) {
    this.set({ dirty: false, fileName });
  }

  /** Keeps the view pointing at things that still exist after an edit or undo. */
  private validView(model: Model, select?: Iterable<string>): Partial<EditorState> {
    let editing = this.state.editing;
    if (editing !== MAIN && !model.submodels.some((s) => s.id === editing)) editing = MAIN;
    const ids = new Set(getAssembly(model, editing).items.map((i) => i.id));
    const selection = new Set([...(select ?? this.state.selection)].filter((id) => ids.has(id)));
    const isolate = this.state.isolate ? new Set([...this.state.isolate].filter((id) => ids.has(id))) : null;
    return { editing, selection, isolate: isolate?.size ? isolate : null };
  }

  /** Selects items, widened to their groups. */
  select(ids: Iterable<string>, mode: "replace" | "add" | "toggle" = "replace") {
    const assembly = getAssembly(this.state.model, this.state.editing);
    const picked = expandGroups(assembly, ids);
    let next: Set<string>;
    if (mode === "replace") next = picked;
    else if (mode === "add") next = new Set([...this.state.selection, ...picked]);
    else {
      next = new Set(this.state.selection);
      const allIn = [...picked].every((id) => next.has(id));
      for (const id of picked) {
        if (allIn) next.delete(id);
        else next.add(id);
      }
    }
    this.set({ selection: next });
  }

  selectAll = () => this.select(getAssembly(this.state.model, this.state.editing).items.filter((i) => !i.hidden).map((i) => i.id));
  clearSelection = () => {
    if (this.state.selection.size) this.set({ selection: EMPTY });
  };

  setEditing(id: string) {
    this.set({ editing: id, selection: EMPTY, isolate: null });
  }

  setIsolate(ids: ReadonlySet<string> | null) {
    this.set({ isolate: ids && ids.size ? new Set(ids) : null });
  }

  setTool = (tool: Tool) => this.set({ tool });
  setSpinStep = (spinStep: number) => this.set({ spinStep });
  setBoxMode = (boxMode: boolean) => this.set({ boxMode });
  rename = (name: string) => this.edit((m) => (m.name === name ? m : { ...m, name }));
}

export function useEditor<T>(store: EditorStore, pick: (s: EditorState) => T): T {
  return useSyncExternalStore(store.subscribe, () => pick(store.get()));
}
