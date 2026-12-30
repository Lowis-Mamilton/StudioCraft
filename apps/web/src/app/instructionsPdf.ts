// Instructions PDF (ADR 0012): a cover, the parts list, then every step of
// every submodel and of the main model, two steps per A4 page. jsPDF loads
// only when exporting.

import { flatten, MAIN, type Model } from "../editor/model";
import type { Library } from "../library/library";
import { thumbnailUrl } from "../library/thumbnails";
import type { ViewState, Viewport } from "../viewport/Viewport";
import * as THREE from "three";
import { bookOf, calloutOf, turnsAt, visibleAt } from "./instructions";
import { brandLogo } from "./pdfBrand";

const W = 210;
const H = 297;
const M = 12;
const SHOT = { w: 1400, h: 900 };

const stateOf = (parts: ViewState["parts"]): ViewState => ({ parts, selection: new Set(), hovered: null, isolate: null, overrides: new Map() });

async function picture(library: Library, part: string): Promise<Uint8Array | null> {
  const p = library.parts.get(part);
  if (!p) return null;
  try {
    return new Uint8Array(await (await fetch(await thumbnailUrl(p))).arrayBuffer());
  } catch {
    return null;
  }
}

export async function exportInstructionsPdf(model: Model, library: Library, view: Viewport, progress: (text: string) => void) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const book = await bookOf(model, library);
  const total = book.reduce((n, a) => n + a.steps.length, 0);
  const title = model.name || "Untitled";
  const pics = new Map<string, Promise<Uint8Array | null>>();
  const pic = (part: string) => {
    if (!pics.has(part)) pics.set(part, picture(library, part));
    return pics.get(part)!;
  };
  const subShots = new Map<string, Promise<string>>();
  const subShot = (id: string) => {
    if (!subShots.has(id)) subShots.set(id, view.snapshot(stateOf(flatten(model, id).map((p) => ({ ...p, hidden: false }))), 600, 600));
    return subShots.get(id)!;
  };

  // ---- Cover ----
  progress("Rendering the cover…");
  const all = flatten(model, MAIN);
  const cover = await view.snapshot(stateOf(all.map((p) => ({ ...p, hidden: false }))), 1400, 1200);
  // The logo's blue across the top, as on the parts boxes; everything lines up on the left margin.
  doc.setFillColor(24, 81, 150).rect(0, 0, W, 34, "F");
  const logo = await brandLogo("white");
  if (logo) doc.addImage(logo, "PNG", M, 8, 57, 17.9);
  doc.setFont("helvetica", "bold").setFontSize(26).setTextColor(21, 35, 58);
  const titleLines = (doc.splitTextToSize(title, W - 2 * M) as string[]).slice(0, 2);
  doc.text(titleLines, M, 52);
  doc.setFont("helvetica", "normal").setFontSize(12).setTextColor(86, 101, 121).text(`${all.length} pieces, ${total} steps`, M, 50 + 11 * titleLines.length);
  doc.addImage(cover, "JPEG", M, 86, W - 2 * M, ((W - 2 * M) * 1200) / 1400);
  doc.setFontSize(9).text(`Made with StudioCraft, ${new Date().toLocaleDateString("en-CA")}`, M, H - 12);
  doc.setTextColor(0);

  // ---- Parts list ----
  progress("Laying out the parts list…");
  const counts = new Map<string, number>();
  for (const p of all) counts.set(p.part, (counts.get(p.part) ?? 0) + 1);
  const parts = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], "en", { numeric: true }));
  const cell = { w: 31, h: 34 };
  const cols = Math.floor((W - 2 * M) / cell.w);
  let y = 0;
  const layout: { page: number; x: number; y: number; part: string; n: number }[] = [];
  parts.forEach(([part, n], i) => {
    if (i % (cols * 7) === 0) {
      doc.addPage();
      doc.setFont("helvetica", "bold").setFontSize(15).text("Parts", M, M + 6);
      y = M + 12;
    }
    const col = i % cols;
    if (i % (cols * 7) !== 0 && col === 0) y += cell.h;
    // Pictures load asynchronously; place them in a second pass.
    layout.push({ page: doc.getNumberOfPages(), x: M + col * cell.w, y, part, n });
  });
  for (const l of layout) {
    doc.setPage(l.page);
    const png = await pic(l.part);
    if (png) doc.addImage(png, "PNG", l.x + 3, l.y, 24, 24);
    doc.setFont("helvetica", "bold").setFontSize(9).text(`${l.n}×`, l.x + 3, l.y + 27.5);
    doc.setFont("helvetica", "normal").setFontSize(7).setTextColor(90).text(library.parts.get(l.part)?.productCode ?? l.part, l.x + 3, l.y + 31);
    doc.setTextColor(0);
  }
  doc.setPage(doc.getNumberOfPages());

  // ---- Steps, two per page ----
  let done = 0;
  let slot = 1;
  for (const section of book) {
    const flat = flatten(model, section.assembly);
    for (const [i, step] of section.steps.entries()) {
      done++;
      progress(`Rendering step ${done} / ${total}…`);
      const visible = visibleAt(section.steps, i);
      const dir = step.view ? new THREE.Vector3(...step.view) : undefined;
      const img = await view.snapshot(stateOf(flat.map((p) => ({ ...p, hidden: !visible.has(p.top) }))), SHOT.w, SHOT.h, dir);
      slot = (slot + 1) % 2;
      if (slot === 0) doc.addPage();
      const y0 = slot === 0 ? M : H / 2 + 2;
      const slotH = H / 2 - M - 4;
      if (i === 0 && book.length > 1) {
        doc.setFont("helvetica", "bold").setFontSize(10).setTextColor(24, 81, 150).text(section.assembly === MAIN ? `Main model: ${section.name}` : `Submodel: ${section.name}`, M, y0 + 4);
        doc.setTextColor(0);
      }
      const top = y0 + (i === 0 && book.length > 1 ? 7 : 0);
      doc.setFont("helvetica", "bold").setFontSize(22).text(String(i + 1), M, top + 9);
      if (turnsAt(section.steps, i)) {
        doc.setFont("helvetica", "bold").setFontSize(9).setTextColor(168, 84, 0).text(["Turn the", "model"], M, top + 15);
        doc.setTextColor(0);
      }
      // Callout: what this step adds.
      const callout = calloutOf(model, section.assembly, step, library);
      let cx = M + 16;
      let cy = top + 1;
      const box = { x: M + 14, y: top - 1 };
      for (const c of callout) {
        if (cx + 17 > W - M) {
          cx = M + 16;
          cy += 21;
        }
        if (c.kind === "part") {
          const png = await pic(c.id);
          if (png) doc.addImage(png, "PNG", cx, cy, 15, 15);
        } else doc.addImage(await subShot(c.id), "JPEG", cx, cy, 15, 15);
        doc.setFont("helvetica", "bold").setFontSize(8).text(`${c.count}×`, cx, cy + 18.5);
        cx += 17;
      }
      const calloutH = cy + 21 - box.y;
      doc.setDrawColor(203, 213, 225).roundedRect(box.x, box.y, Math.min(W - M - box.x, callout.length * 17 + 4), calloutH, 2, 2);
      // The picture, as large as the slot allows.
      const availH = slotH - (calloutH + (top - y0)) - 2;
      const availW = W - 2 * M;
      const scale = Math.min(availW / SHOT.w, availH / SHOT.h);
      const iw = SHOT.w * scale;
      const ih = SHOT.h * scale;
      doc.addImage(img, "JPEG", M + (availW - iw) / 2, box.y + calloutH + 2, iw, ih);
      if (slot === 0) doc.setDrawColor(226, 232, 240).line(M, H / 2, W - M, H / 2);
    }
  }

  // ---- Page numbers ----
  const pages = doc.getNumberOfPages();
  for (let p = 2; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont("helvetica", "normal").setFontSize(8).setTextColor(120).text(`${title}, page ${p} of ${pages}`, W - M, H - 6, { align: "right" });
  }
  progress("Saving…");
  const url = URL.createObjectURL(new Blob([doc.output("arraybuffer")], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${title.replace(/[\\/:*?"<>|]+/g, "_")} - instructions.pdf`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
