// The instructions booklet of a model: what goes on its pages and the pictures
// on them, shared by the preview and the PDF export (ADR 0012).

import * as THREE from "three";
import { flatten, MAIN, type Model, type Step } from "../editor/model";
import { numbersOf } from "../editor/steps";
import type { Library } from "../library/library";
import { thumbnailUrl } from "../library/thumbnails";
import type { ViewState, Viewport } from "../viewport/Viewport";
import { type BookInput, type Picture } from "./bookPages";
import { bookOf, calloutOf, shownCallout, turnsAt, visibleAt } from "./instructions";

export const PRINT_FONT = 'Arial, "Microsoft JhengHei", "PingFang TC", sans-serif';
export const PRINT_COLORS = { ink: "#15233a", muted: "#566579", blue: "#185196", white: "#ffffff", signal: "#a85400", line: "#c3ccd6" };

export type Section = Awaited<ReturnType<typeof bookOf>>[number];

let ruler: CanvasRenderingContext2D | null = null;
/** Width of a printed line in mm (Arial has Helvetica's widths). */
export function measureText(text: string, pt: number, bold: boolean): number {
  ruler ??= document.createElement("canvas").getContext("2d")!;
  ruler.font = `${bold ? "bold " : ""}100px ${PRINT_FONT}`;
  return (ruler.measureText(text).width / 100) * pt * 0.3528;
}

export function bookInput(model: Model, library: Library, sections: Section[]): BookInput {
  const all = flatten(model, MAIN);
  const counts = new Map<string, number>();
  for (const p of all) counts.set(p.part, (counts.get(p.part) ?? 0) + 1);
  const codeOf = (part: string) => library.parts.get(part)?.productCode ?? part;
  return {
    title: model.name || "Untitled",
    pieces: all.length,
    date: new Date().toLocaleDateString("en-CA"),
    booklet: model.booklet ?? {},
    parts: [...counts.entries()].map(([part, n]) => ({ part, n, code: codeOf(part) })).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true })),
    sections: sections.map((s) => {
      const numbers = numbersOf(s.steps);
      return {
        assembly: s.assembly,
        name: s.name,
        main: s.assembly === MAIN,
        steps: s.steps.map((step, i) => ({
          step,
          number: numbers[i]!,
          turn: turnsAt(s.steps, i),
          callout: shownCallout(calloutOf(model, s.assembly, step, library), step).map((c) => ({ ...c, code: c.kind === "part" ? codeOf(c.id) : c.name })),
        })),
      };
    }),
    measure: measureText,
  };
}

const stateOf = (parts: ViewState["parts"], highlight?: ReadonlySet<string>): ViewState => ({ parts, selection: new Set(), hovered: null, isolate: null, overrides: new Map(), highlight });
const KEEP = 160;

/** Draws and remembers the pictures of a booklet, one at a time; the page being looked at before the small ones. */
export class BookPictures {
  private done = new Map<string, string>();
  private waiting: { first: boolean; run: () => Promise<void> }[] = [];
  private busy = false;
  private contents = new WeakMap<object, number>();
  private versions = 0;

  constructor(
    private view: Viewport,
    private library: Library,
  ) {}

  /** Changes when parts are added, moved or deleted, not when only the steps change. */
  private contentsOf(model: Model): string {
    return [model.main, ...model.submodels]
      .map((a) => {
        if (!this.contents.has(a.items)) this.contents.set(a.items, ++this.versions);
        return this.contents.get(a.items);
      })
      .join();
  }

  key(model: Model, sections: Section[], picture: Picture, w: number, h: number): string {
    if (picture.kind === "logo") return "logo";
    if (picture.kind === "part") return `part:${picture.part}`;
    const base = `${this.contentsOf(model)}|${Math.round(w)}x${Math.round(h)}`;
    if (picture.kind === "model") return `model|${base}`;
    if (picture.kind === "submodel") return `sub:${picture.id}|${base}`;
    const steps = sections.find((s) => s.assembly === picture.assembly)?.steps ?? [];
    const s = steps[picture.index];
    const tint = model.booklet?.highlight ? s?.items.join() : "";
    return `${picture.assembly}|${base}|${[s?.view, s?.zoom, s?.shift].join(";")}|${tint}|${[...visibleAt(steps, picture.index)].join()}`;
  }

  cached = (key: string) => this.done.get(key);

  /** The picture at `w`×`h` pixels; null when it is no longer wanted by the time it is its turn. */
  async get(model: Model, sections: Section[], picture: Picture, w: number, h: number, { wanted = () => true, first = true }: { wanted?: () => boolean; first?: boolean } = {}): Promise<string | null> {
    const key = this.key(model, sections, picture, w, h);
    const hit = this.done.get(key);
    if (hit) return hit;
    const run = async () => {
      if (!wanted()) return null;
      const again = this.done.get(key);
      if (again) return again;
      const url = await this.draw(model, sections, picture, Math.round(w), Math.round(h));
      if (url) {
        this.done.set(key, url);
        for (const old of this.done.keys()) {
          if (this.done.size <= KEEP) break;
          if (!old.startsWith("part:") && old !== "logo") this.done.delete(old);
        }
      }
      return url;
    };
    // Part pictures have their own queue: pictures of the model must not wait for them.
    if (picture.kind === "part" || picture.kind === "logo") return run();
    // Queue only once its parts are here: a page that is ready does not wait for another's downloads.
    const scene = this.sceneOf(model, sections, picture);
    if (scene) await this.view.ensureMeshes(scene.parts.filter((p) => !p.hidden).map((p) => p.part));
    return new Promise((resolve, reject) => {
      this.waiting.push({ first, run: () => run().then(resolve, reject) });
      void this.work();
    });
  }

  private async work() {
    if (this.busy) return;
    this.busy = true;
    while (this.waiting.length) {
      const i = this.waiting.findIndex((w) => w.first);
      await this.waiting.splice(Math.max(0, i), 1)[0]!.run();
    }
    this.busy = false;
  }

  private async draw(model: Model, sections: Section[], picture: Picture, w: number, h: number): Promise<string | null> {
    if (picture.kind === "logo") return new URL("brand/matrix-logo-white.png", document.baseURI).href;
    if (picture.kind === "part") {
      const p = this.library.parts.get(picture.part);
      return p ? thumbnailUrl(p, true) : null;
    }
    const scene = this.sceneOf(model, sections, picture);
    if (!scene) return null;
    const { parts, step } = scene;
    return this.view.snapshot(stateOf(parts, step && model.booklet?.highlight ? new Set(step.items) : undefined), w, h, step?.view ? new THREE.Vector3(...step.view) : undefined, step);
  }

  /** The parts in a picture of the model, and the step it belongs to; null for other pictures. */
  private sceneOf(model: Model, sections: Section[], picture: Picture) {
    if (picture.kind === "part" || picture.kind === "logo") return null;
    if (picture.kind !== "step") return { parts: flatten(model, picture.kind === "model" ? MAIN : picture.id).map((p) => ({ ...p, hidden: false })), step: undefined };
    const steps = sections.find((s) => s.assembly === picture.assembly)?.steps ?? [];
    const step: Step | undefined = steps[picture.index];
    if (!step) return null;
    const visible = visibleAt(steps, picture.index);
    return { parts: flatten(model, picture.assembly).map((p) => ({ ...p, hidden: !visible.has(p.top) })), step };
  }
}
