// Instructions PDF (ADR 0012): draws the pages of bookPages.ts with jsPDF,
// which loads only when exporting.

import type { Model } from "../editor/model";
import type { Library } from "../library/library";
import { bookInput, type BookPictures, PRINT_COLORS, PRINT_FONT } from "./book";
import { layoutBook, PAPERS } from "./bookPages";
import { bookOf } from "./instructions";

/** Printed pictures: 10 px per mm (254 dpi), up to this many pixels a side. */
const PX_PER_MM = 10;
const MAX_PX = 2200;

/** The PDF's own fonts only know Western letters; other text (Chinese) is placed as a picture. */
const plain = (text: string) => /^[\u0020-\u007e\u00a0-\u00ff]*$/.test(text);

function textPicture(text: string, pt: number, bold: boolean, color: string) {
  const px = pt * 0.3528 * 16; // 16 px per mm
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const font = `${bold ? "bold " : ""}${px}px ${PRINT_FONT}`;
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 4;
  canvas.height = Math.ceil(px * 1.5);
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.fillText(text, 0, px * 1.1);
  return { url: canvas.toDataURL("image/png"), w: canvas.width / 16, h: canvas.height / 16, baseline: (px * 1.1) / 16 };
}

async function bytesOf(url: string): Promise<Uint8Array | null> {
  try {
    const r = await fetch(url);
    return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export async function exportInstructionsPdf(model: Model, library: Library, pictures: BookPictures, progress: (text: string) => void) {
  const { jsPDF } = await import("jspdf");
  const sections = await bookOf(model, library);
  const input = bookInput(model, library, sections);
  const pages = layoutBook(input);
  const paper = PAPERS[model.booklet?.paper ?? "a4"];
  const doc = new jsPDF({ unit: "mm", format: [paper.w, paper.h], orientation: "landscape", compress: true });
  const loaded = new Map<string, Promise<Uint8Array | null>>();

  for (const [i, page] of pages.entries()) {
    progress(`Page ${i + 1} of ${pages.length}…`);
    if (i > 0) doc.addPage([paper.w, paper.h], "landscape");
    for (const e of page.els) {
      if (e.type === "box") {
        if (e.fill) doc.setFillColor(PRINT_COLORS[e.fill]);
        if (e.stroke) doc.setDrawColor(PRINT_COLORS[e.stroke]).setLineWidth(0.25);
        const style = e.fill && e.stroke ? "FD" : e.fill ? "F" : "S";
        if (e.r) doc.roundedRect(e.x, e.y, e.w, e.h, e.r, e.r, style);
        else doc.rect(e.x, e.y, e.w, e.h, style);
      } else if (e.type === "text") {
        const x = e.align === "right" ? e.x - input.measure(e.text, e.pt, !!e.bold) : e.x;
        if (plain(e.text)) doc.setFont("helvetica", e.bold ? "bold" : "normal").setFontSize(e.pt).setTextColor(PRINT_COLORS[e.color]).text(e.text, x, e.y);
        else {
          const t = textPicture(e.text, e.pt, !!e.bold, PRINT_COLORS[e.color]);
          doc.addImage(t.url, "PNG", x, e.y - t.baseline, t.w, t.h);
        }
      } else {
        const scale = Math.min(PX_PER_MM, MAX_PX / Math.max(e.w, e.h));
        const url = await pictures.get(model, sections, e.picture, e.w * scale, e.h * scale);
        if (!url) continue;
        if (url.startsWith("data:image/jpeg")) doc.addImage(url, "JPEG", e.x, e.y, e.w, e.h);
        else {
          if (!loaded.has(url)) loaded.set(url, bytesOf(url));
          const png = await loaded.get(url)!;
          if (png) doc.addImage(png, "PNG", e.x, e.y, e.w, e.h, url);
        }
      }
    }
  }

  progress("Saving…");
  const url = URL.createObjectURL(new Blob([doc.output("arraybuffer")], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(model.name || "Untitled").replace(/[\\/:*?"<>|]+/g, "_")} - instructions.pdf`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
