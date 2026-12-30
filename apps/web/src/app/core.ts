// What the builder's bars and panels share.

import { useSyncExternalStore } from "react";
import type { EditorStore } from "../editor/store";
import type { Controller } from "../viewport/controller";
import type { Viewport } from "../viewport/Viewport";
import type { Actions } from "./actions";
import type { Checker } from "./checks";
import type { InstrView } from "./InstructionsPanel";

export interface Core {
  store: EditorStore;
  view: Viewport;
  ctl: Controller;
  actions: Actions;
  checker: Checker;
  /** What instructions mode shows instead of the edited assembly (ADR 0012). */
  instr: { current: InstrView | null };
}

export type Panel = "none" | "parts" | "model" | "checks" | "menu";

/** The things that open over or instead of the builder. */
export interface Openers {
  bom: () => void;
  instructions: () => void;
  render: () => void;
  shortcuts: () => void;
  offline: () => void;
}

export function useController<T>(ctl: Controller, pick: (s: ReturnType<Controller["get"]>) => T): T {
  return useSyncExternalStore(ctl.subscribe, () => pick(ctl.get()));
}
