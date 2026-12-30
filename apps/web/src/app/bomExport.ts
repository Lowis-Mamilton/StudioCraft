// BOM exports (ADR 0011): Excel and PDF with part pictures. The libraries
// load only when an export is asked for.

import { type Bom, orderText } from "../editor/bom";
import type { Library } from "../library/library";
import { thumbnailUrl } from "../library/thumbnails";
import { brandLogo } from "./pdfBrand";

const money = (n: number | null) => (n === null ? "" : `NT$${n.toLocaleString("en-US")}`);

/** PNG bytes of a row's picture, or null. */
async function picture(library: Library, part: string): Promise<Uint8Array | null> {
  const p = library.parts.get(part);
  if (!p) return null;
  try {
    const url = await thumbnailUrl(p);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  } catch {
    return null;
  }
}

function download(data: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const fileBase = (name: string) => (name.trim() || "Untitled").replace(/[\\/:*?"<>|]+/g, "_");

export async function exportExcel(bom: Bom, modelName: string, library: Library) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "StudioCraft";
  const ws = wb.addWorksheet("Parts list");
  ws.columns = [
    { header: "Picture", key: "pic", width: 11 },
    { header: "Code", key: "code", width: 16 },
    { header: "Name", key: "name", width: 44 },
    { header: "Category", key: "category", width: 20 },
    { header: "Qty in model", key: "qty", width: 12 },
    { header: "Pieces per pack", key: "pack", width: 15 },
    { header: "Packs to order", key: "order", width: 14 },
    { header: "Price per pack (NT$)", key: "price", width: 19 },
    { header: "Subtotal (NT$)", key: "subtotal", width: 15 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const [i, r] of bom.rows.entries()) {
    const row = ws.addRow({ code: r.product ?? `${r.key} (not in store)`, name: r.name, category: r.category, qty: r.qty, pack: r.product ? r.pack : "", order: r.product ? r.orderQty : "", price: r.price ?? "", subtotal: r.subtotal ?? "" });
    row.height = 48;
    row.alignment = { vertical: "middle", wrapText: true };
    const png = await picture(library, r.parts[0]!);
    if (png) {
      const id = wb.addImage({ buffer: png.buffer as ArrayBuffer, extension: "png" });
      ws.addImage(id, { tl: { col: 0.1, row: i + 1.05 }, ext: { width: 60, height: 60 } });
    }
  }
  const total = ws.addRow({ name: "Total", subtotal: bom.total });
  total.font = { bold: true };
  if (bom.unpriced) ws.addRow({ name: `${bom.unpriced} item(s) priced on request are not in the total.` });
  download(await wb.xlsx.writeBuffer(), `${fileBase(modelName)} - parts list.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}

export async function exportPdf(bom: Bom, modelName: string, library: Library) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const logo = await brandLogo("blue");
  const W = 210;
  const M = 12;
  let y = M;
  const header = () => {
    if (logo) doc.addImage(logo, "PNG", W - M - 35, y, 35, 11);
    doc.setFont("helvetica", "bold").setFontSize(15).text(`Parts for ${modelName || "Untitled"}`, M, y + 5);
    doc.setFont("helvetica", "normal").setFontSize(9).setTextColor(110).text(`${bom.pieces} pieces, ${bom.rows.length} items. Made with StudioCraft, ${new Date().toLocaleDateString("en-CA")}`, M, y + 11);
    doc.setTextColor(0);
    y += 17;
    doc.setFont("helvetica", "bold").setFontSize(8.5);
    const cols: [string, number, "left" | "right"][] = [["Code", M + 18, "left"], ["Name", M + 48, "left"], ["Qty", 150, "right"], ["Order", 164, "right"], ["Price", 181, "right"], ["Subtotal", W - M, "right"]];
    for (const [t, x, align] of cols) doc.text(t, x, y, { align });
    doc.setDrawColor(200).line(M, y + 1.5, W - M, y + 1.5);
    y += 4;
    doc.setFont("helvetica", "normal");
  };
  header();
  for (const r of bom.rows) {
    if (y + 16 > 297 - M) {
      doc.addPage();
      y = M;
      header();
    }
    const png = await picture(library, r.parts[0]!);
    if (png) doc.addImage(png, "PNG", M, y, 14, 14);
    doc.setFontSize(8.5);
    const mid = y + 8;
    doc.text(r.product ?? r.key, M + 18, mid);
    const name = doc.splitTextToSize(!r.product ? `${r.name} (not in store)` : r.pack > 1 ? `${r.name} (pack of ${r.pack})` : r.name, 84) as string[];
    doc.text(name.slice(0, 2), M + 48, mid - (name.length > 1 ? 2 : 0));
    doc.text(String(r.qty), 150, mid, { align: "right" });
    if (r.product) doc.text(orderText(r), 164, mid, { align: "right" });
    doc.text(money(r.price), 181, mid, { align: "right" });
    doc.text(money(r.subtotal), W - M, mid, { align: "right" });
    doc.setDrawColor(235).line(M, y + 15.5, W - M, y + 15.5);
    y += 16;
  }
  doc.setFont("helvetica", "bold").setFontSize(10).text(`Total ${money(bom.total)}`, W - M, y + 6, { align: "right" });
  if (bom.unpriced) doc.setFont("helvetica", "normal").setFontSize(8).text(`${bom.unpriced} item(s) priced on request are not in the total.`, W - M, y + 11, { align: "right" });
  download(doc.output("arraybuffer"), `${fileBase(modelName)} - parts list.pdf`, "application/pdf");
}
