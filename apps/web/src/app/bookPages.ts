// The printed instructions as pages of simple elements in millimetres
// (ADR 0012). Pure: the preview draws the pages as SVG and the export draws
// the same pages with jsPDF, so what is shown is what gets printed.

import type { Booklet, Step } from "../editor/model";
import type { CalloutEntry } from "./instructions";

export const PAPERS = { a4: { w: 297, h: 210 }, letter: { w: 279.4, h: 215.9 } };
export const BOOK_DEFAULTS = { paper: "a4", perPage: 2, cover: true, partsList: true, codes: false, highlight: false } as const;

export type Picture =
  | { kind: "logo" }
  | { kind: "part"; part: string }
  | { kind: "submodel"; id: string }
  | { kind: "model" }
  | { kind: "step"; assembly: string; index: number };

/** Parts of a step that can be picked, dragged and changed in the preview. */
export type Handle = "number" | "parts" | "picture" | "note";

type Color = "ink" | "muted" | "blue" | "white" | "signal" | "line";

export type El = { step?: number; handle?: Handle } & (
  | { type: "text"; x: number; y: number; pt: number; text: string; color: Color; bold?: boolean; align?: "right" }
  | { type: "box"; x: number; y: number; w: number; h: number; fill?: Color; stroke?: Color; r?: number }
  | { type: "image"; x: number; y: number; w: number; h: number; picture: Picture }
);

export interface Page {
  kind: "cover" | "parts" | "steps";
  els: El[];
}

export interface BookStep {
  step: Step;
  number: number;
  /** As printed (typed counts applied). */
  callout: (CalloutEntry & { code: string })[];
  turn: boolean;
}

export interface BookInput {
  title: string;
  pieces: number;
  date: string;
  booklet: Booklet;
  parts: { part: string; code: string; n: number }[];
  sections: { assembly: string; name: string; main: boolean; steps: BookStep[] }[];
  /** Width of a line of text in mm. */
  measure: (text: string, pt: number, bold: boolean) => number;
}

const M = 12;
const PT = 0.3528;

/** Breaks text into lines; also between Chinese characters, which have no spaces. */
export function wrap(text: string, width: number, measure: (t: string) => number): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = "";
    for (const word of para.match(/[\u2e80-\u9fff\uff00-\uffef]|[^\s\u2e80-\u9fff\uff00-\uffef]+\s*|\s+/g) ?? []) {
      if (line && measure((line + word).trimEnd()) > width) {
        out.push(line.trimEnd());
        line = word.trimStart();
      } else line += word;
    }
    out.push(line.trimEnd());
  }
  return out;
}

const within = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

export function layoutBook(input: BookInput): Page[] {
  const set = { ...BOOK_DEFAULTS, ...input.booklet };
  const { w: W, h: H } = PAPERS[set.paper];
  const title = set.title || input.title;
  const pages: Page[] = [];

  if (set.cover) {
    const band = 98;
    const text = band - 2 * M;
    const lines = wrap(title, text, (t) => input.measure(t, 26, true)).slice(0, 4);
    const total = input.sections.reduce((n, s) => n + s.steps.length, 0);
    const sub = wrap(set.subtitle || `${input.pieces} pieces, ${total} steps`, text, (t) => input.measure(t, 12, false)).slice(0, 5);
    const top = H / 2 - (lines.length * 11) / 2;
    pages.push({
      kind: "cover",
      els: [
        { type: "box", x: 0, y: 0, w: band, h: H, fill: "blue" },
        { type: "image", x: M, y: M, w: 60, h: 18.9, picture: { kind: "logo" } },
        ...lines.map((t, i): El => ({ type: "text", x: M, y: top + i * 11, pt: 26, bold: true, color: "white", text: t })),
        ...sub.map((t, i): El => ({ type: "text", x: M, y: top + lines.length * 11 + i * 6, pt: 12, color: "white", text: t })),
        { type: "text", x: M, y: H - M, pt: 9, color: "white", text: `Made with StudioCraft, ${input.date}` },
        { type: "image", x: band + 8, y: M, w: W - band - 8 - M, h: H - 2 * M, picture: { kind: "model" } },
      ],
    });
  }

  if (set.partsList) {
    const cell = { w: 34, h: 36 };
    const cols = Math.floor((W - 2 * M) / cell.w);
    const rows = Math.floor((H - 2 * M - 12) / cell.h);
    for (let i = 0; i < input.parts.length; i += cols * rows) {
      const els: El[] = [{ type: "text", x: M, y: M + 6, pt: 16, bold: true, color: "ink", text: "Parts" }];
      input.parts.slice(i, i + cols * rows).forEach((p, k) => {
        const x = M + (k % cols) * cell.w;
        const y = M + 12 + Math.floor(k / cols) * cell.h;
        els.push(
          { type: "image", x, y, w: 25, h: 25, picture: { kind: "part", part: p.part } },
          { type: "text", x, y: y + 28.5, pt: 10, bold: true, color: "ink", text: `${p.n}×` },
          { type: "text", x, y: y + 32, pt: 7, color: "muted", text: p.code },
        );
      });
      pages.push({ kind: "parts", els });
    }
  }

  const cols = set.perPage === 1 ? 1 : 2;
  const rows = set.perPage === 4 ? 2 : 1;
  const gap = 8;
  const foot = 6;
  const slot = { w: (W - 2 * M - (cols - 1) * gap) / cols, h: (H - 2 * M - foot - (rows - 1) * gap) / rows };
  let n = 0;
  let page: Page | null = null;
  for (const section of input.sections) {
    section.steps.forEach((s, i) => {
      const at = n % set.perPage;
      if (at === 0) {
        page = { kind: "steps", els: [] };
        pages.push(page);
        if (cols === 2) page.els.push({ type: "box", x: W / 2 - 0.1, y: M, w: 0.2, h: H - 2 * M - foot, fill: "line" });
        if (rows === 2) page.els.push({ type: "box", x: M, y: M + slot.h + gap / 2 - 0.1, w: W - 2 * M, h: 0.2, fill: "line" });
      }
      const x0 = M + (at % cols) * (slot.w + gap);
      const y0 = M + Math.floor(at / cols) * (slot.h + gap);
      page!.els.push(...stepElements(s, { x: x0, y: y0, ...slot }, { W, H }, n, { kind: "step", assembly: section.assembly, index: i }, set.codes, input.measure,
        i === 0 && input.sections.length > 1 ? `${section.main ? "Main model" : "Submodel"}: ${section.name}` : null));
      n++;
    });
  }

  pages.forEach((p, i) => {
    if (p.kind !== "cover") p.els.push({ type: "text", x: W - M, y: H - 7, pt: 8, color: "muted", align: "right", text: `${title}, page ${i + 1} of ${pages.length}` });
  });
  return pages;
}

function stepElements(s: BookStep, slot: { x: number; y: number; w: number; h: number }, paper: { W: number; H: number }, step: number, picture: Picture, codes: boolean, measure: BookInput["measure"], heading: string | null): El[] {
  const move = (handle: "number" | "parts" | "note", x: number, y: number, w: number, h: number): [number, number] => {
    const d = s.step.move?.[handle] ?? [0, 0];
    return [within(x + d[0], 3, paper.W - 3 - w), within(y + d[1], 3, paper.H - 3 - h)];
  };
  const els: El[] = [];
  let top = slot.y;
  if (heading) {
    els.push({ type: "text", x: slot.x, y: top + 4, pt: 10, bold: true, color: "blue", text: heading });
    top += 7;
  }
  const label = String(s.number);
  const numberW = Math.max(16, measure(label, 26, true) + 3);

  // Parts box: smaller pictures when a step adds many kinds of parts.
  let partsH = 0;
  const box: El[] = [];
  if (s.callout.length) {
    const room = slot.w - numberW - 4;
    let size = 18;
    let cols = 1;
    let cellH = 0;
    for (; ; size -= 1) {
      cols = Math.max(1, Math.floor(room / (size + 2)));
      cellH = size + (codes ? 8 : 5);
      if (size <= 9 || Math.ceil(s.callout.length / cols) * cellH <= slot.h * 0.38) break;
    }
    const rows = Math.ceil(s.callout.length / cols);
    const w = Math.min(cols, s.callout.length) * (size + 2) + 2;
    partsH = rows * cellH + 2;
    const [bx, by] = move("parts", slot.x + numberW, top, w, partsH);
    box.push({ type: "box", x: bx, y: by, w, h: partsH, fill: "white", stroke: "line", r: 2, step, handle: "parts" });
    s.callout.forEach((c, k) => {
      const x = bx + 2 + (k % cols) * (size + 2);
      const y = by + 1 + Math.floor(k / cols) * cellH;
      box.push(
        { type: "image", x, y, w: size, h: size, picture: c.kind === "part" ? { kind: "part", part: c.id } : { kind: "submodel", id: c.id }, step, handle: "parts" },
        { type: "text", x: x + 0.5, y: y + size + 3.2, pt: 9, bold: true, color: "ink", text: `${c.count}×`, step, handle: "parts" },
      );
      if (codes) box.push({ type: "text", x: x + 0.5, y: y + size + 6, pt: 5.5, color: "muted", text: c.code, step, handle: "parts" });
    });
  }

  const noteLines = s.step.note ? wrap(s.step.note, slot.w, (t) => measure(t, 10, false)) : [];
  const noteH = noteLines.length ? noteLines.length * 4.6 + 2 : 0;
  const headH = Math.max(partsH, s.turn ? 20 : 11) + 2;
  // The picture first: boxes dragged onto it stay on top.
  els.push({ type: "image", x: slot.x, y: top + headH, w: slot.w, h: Math.max(20, slot.y + slot.h - top - headH - noteH), picture, step, handle: "picture" }, ...box);
  const [nx, ny] = move("number", slot.x, top, numberW - 2, s.turn ? 18 : 10);
  els.push({ type: "text", x: nx, y: ny + 26 * PT, pt: 26, bold: true, color: "ink", text: label, step, handle: "number" });
  if (s.turn) ["Turn the", "model"].forEach((t, k) => els.push({ type: "text", x: nx, y: ny + 13.5 + k * 3.6, pt: 8.5, bold: true, color: "signal", text: t, step, handle: "number" }));
  if (noteLines.length) {
    const [tx, ty] = move("note", slot.x, slot.y + slot.h - noteH, slot.w, noteH);
    noteLines.forEach((t, k) => els.push({ type: "text", x: tx, y: ty + 4.4 + k * 4.6, pt: 10, color: "ink", text: t, step, handle: "note" }));
  }
  return els;
}
