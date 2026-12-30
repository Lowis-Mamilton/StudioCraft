// Parts list (ADR 0011): the whole model counted by store product, with
// Excel / PDF export and "Add to MATRIX Store cart".

import { FileSpreadsheet, FileText, ShoppingCart, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { buildBom, cartHash, orderText } from "../editor/bom";
import { flatten, MAIN } from "../editor/model";
import { type EditorStore, useEditor } from "../editor/store";
import { CATALOG_BASE, type Library, NOT_IN_STORE } from "../library/library";
import { thumbnailUrl } from "../library/thumbnails";
import { exportExcel, exportPdf } from "./bomExport";

const money = (n: number | null) => (n === null ? "—" : `NT$${n.toLocaleString("en-US")}`);

export function BomDialog({ store, library, onClose, notify }: { store: EditorStore; library: Library; onClose: () => void; notify: (t: string, k?: "info" | "error") => void }) {
  const model = useEditor(store, (s) => s.model);
  const bom = useMemo(
    () =>
      buildBom(
        flatten(model, MAIN).map((p) => ({ part: p.part, product: p.product })),
        (part, product) => {
          const lp = library.parts.get(part);
          const prod = product ? library.products.get(product) : undefined;
          return { name: prod?.name ?? lp?.name ?? part, category: lp?.category ?? NOT_IN_STORE, price: prod?.price, pack: prod?.pack, moq: prod?.moq };
        },
      ),
    [model, library],
  );
  const [busy, setBusy] = useState<string | null>(null);
  const run = (what: string, fn: () => Promise<void>) => async () => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      notify(`${what} failed: ${(e as Error).message}`, "error");
    } finally {
      setBusy(null);
    }
  };
  const storeRows = bom.rows.filter((r) => r.product).length;

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal bom" role="dialog" aria-label="Parts list" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <div>
            <h2>Parts list</h2>
            <p className="muted">
              {bom.pieces} pieces in {bom.rows.length} items, total {money(bom.total)}
              {bom.unpriced ? ` (+${bom.unpriced} on request)` : ""}
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close parts list">
            <X size={20} />
          </button>
        </header>
        <div className="bom-table-wrap">
          {bom.rows.length === 0 ? (
            <p className="muted bom-empty">The model has no parts yet.</p>
          ) : (
            <table className="bom-table">
              <thead>
                <tr>
                  <th />
                  <th>Code</th>
                  <th>Name</th>
                  <th className="num">Qty</th>
                  <th className="num" title="Packs to order; the store's minimum applies">
                    Order
                  </th>
                  <th className="num" title="Price of one pack">
                    Price
                  </th>
                  <th className="num">Subtotal</th>
                </tr>
              </thead>
              <tbody>
                {bom.rows.map((r) => (
                  <tr key={r.key} className={r.product ? "" : "not-in-store"}>
                    <td>
                      <Thumb library={library} part={r.parts[0]!} />
                    </td>
                    <td className="code">{r.product ?? r.key}</td>
                    <td>
                      {r.name}
                      {!r.product && <span className="muted aside">not in store</span>}
                      {r.pack > 1 && <span className="muted aside">pack of {r.pack}</span>}
                    </td>
                    <td className="num">{r.qty}</td>
                    <td className="num">{r.product ? orderText(r) : ""}</td>
                    <td className="num">{money(r.price)}</td>
                    <td className="num">{money(r.subtotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <footer className="modal-foot">
          <button className="btn" disabled={!bom.rows.length || !!busy} onClick={run("Excel export", () => exportExcel(bom, model.name, library))}>
            <FileSpreadsheet size={16} /> {busy === "Excel export" ? "Exporting…" : "Excel"}
          </button>
          <button className="btn" disabled={!bom.rows.length || !!busy} onClick={run("PDF export", () => exportPdf(bom, model.name, library))}>
            <FileText size={16} /> {busy === "PDF export" ? "Exporting…" : "PDF"}
          </button>
          <span className="spacer" />
          <a
            className={`btn primary ${storeRows ? "" : "disabled"}`}
            href={storeRows ? `${CATALOG_BASE}${cartHash(bom)}` : undefined}
            target="_blank"
            rel="noopener"
            aria-disabled={!storeRows}
          >
            <ShoppingCart size={16} /> Add to MATRIX Store cart
          </a>
        </footer>
      </div>
    </div>
  );
}

export function Thumb({ library, part }: { library: Library; part: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const p = library.parts.get(part);
    let alive = true;
    if (p) thumbnailUrl(p).then((u) => alive && setSrc(u), () => {});
    return () => {
      alive = false;
    };
  }, [library, part]);
  return <span className="bom-thumb">{src && <img src={src} alt="" />}</span>;
}
