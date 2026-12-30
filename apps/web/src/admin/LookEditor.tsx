// Colours, category and name of a part (ADR 0015): what the STEP file or the
// store catalog has wrong or missing.

import { useEffect, useRef, useState } from "react";
import { type PartEdits, type PartFile, paintOf } from "../parts/partFile";

/** Colours of real MATRIX parts, offered in the colour picker. */
export const MATRIX_COLORS: [name: string, hex: string][] = [
  ["Silver aluminium", "#e5eaed"],
  ["Steel", "#c6c1bc"],
  ["Dark grey", "#4a4e53"],
  ["Black", "#2b2d30"],
  ["White", "#f4f5f5"],
  ["MATRIX blue", "#1c5fae"],
  ["Dark blue", "#1d4d96"],
  ["Brass", "#c9a24a"],
];

interface Props {
  part: PartFile;
  /** Colour groups in the mesh: "#rrggbb" or "#rrggbb/<body>". */
  materials: string[];
  edits: PartEdits;
  onChange: (edits: PartEdits) => void;
  /** The material picked in the 3D view. */
  picked: string | null;
  onPick: (material: string | null) => void;
  categories: string[];
  photo: string | null;
}

/** Edits without empty fields; undefined when nothing is left. */
export function tidyEdits(e: PartEdits): PartEdits | undefined {
  const paint = Object.keys(e.paint ?? {}).length ? e.paint : undefined;
  const out = { ...(e.name?.trim() ? { name: e.name.trim() } : {}), ...(e.category ? { category: e.category } : {}), ...(paint ? { paint } : {}) };
  return Object.keys(out).length ? out : undefined;
}

export function LookEditor({ part, materials, edits, onChange, picked, onPick, categories, photo }: Props) {
  const [showBodies, setShowBodies] = useState(false);
  const pickedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (picked?.includes("/")) setShowBodies(true);
  }, [picked]);
  useEffect(() => pickedRow.current?.scrollIntoView({ block: "nearest" }), [picked, showBodies]);

  const colors = [...new Set(materials.map((m) => m.split("/")[0]!))];
  const setPaint = (key: string, hex: string | null) => {
    const { [key]: _old, ...rest } = edits.paint ?? {};
    onChange({ ...edits, paint: hex ? { ...rest, [key]: hex } : rest });
  };
  const row = (key: string, label: string, body: boolean) => {
    const own = edits.paint?.[key];
    const now = paintOf(key, edits.paint) ?? key.split("/")[0]!;
    return (
      <li key={key} ref={key === picked ? pickedRow : undefined} className={`${body ? "body" : ""} ${key === picked ? "selected" : ""}`} onClick={() => onPick(key)}>
        <span className="look-label">{label}</span>
        <input type="color" list="matrix-colors" value={now} aria-label={`Colour of ${label}`} onChange={(e) => setPaint(key, e.target.value)} />
        <code>{now}</code>
        <button className="ghost" disabled={!own} onClick={(e) => (e.stopPropagation(), setPaint(key, null))}>
          Reset
        </button>
      </li>
    );
  };

  return (
    <section className="look" aria-label="Look and category">
      <div className="look-main">
        <h3>Colours</h3>
        <p className="muted">Click the part in the picture above, or pick from the list. The builder uses these instead of the STEP file’s.</p>
        <datalist id="matrix-colors">
          {MATRIX_COLORS.map(([n, hex]) => (
            <option key={hex} value={hex}>
              {n}
            </option>
          ))}
        </datalist>
        <ul>
          {colors.map((c) => {
            const bodies = materials.filter((m) => m.startsWith(`${c}/`));
            return (
              <li key={c} className="group">
                <ul>
                  {row(c, bodies.length > 1 ? `All ${bodies.length} pieces in ${c}` : `STEP colour ${c}`, false)}
                  {showBodies && bodies.length > 1 && bodies.map((b) => row(b, `Piece ${b.split("/")[1]}`, true))}
                </ul>
              </li>
            );
          })}
        </ul>
        {materials.some((m) => m.includes("/")) && (
          <label>
            <input type="checkbox" checked={showBodies} onChange={(e) => setShowBodies(e.target.checked)} /> Colour the pieces separately
          </label>
        )}
        {part.productCode ? (
          <p className="muted">Name and category come from store product {part.productCode}.</p>
        ) : (
          <div className="look-fields">
            <p className="muted">No store product uses {part.source.file}. If the store sells this part, add the file name to that product’s CAD files in the store admin. Otherwise give it a place here:</p>
            <label>
              Category
              <select value={edits.category ?? ""} onChange={(e) => onChange({ ...edits, category: e.target.value || undefined })}>
                <option value="">Not in store</option>
                {categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            <label>
              Name
              <input value={edits.name ?? ""} placeholder={part.name} onChange={(e) => onChange({ ...edits, name: e.target.value })} />
            </label>
          </div>
        )}
      </div>
      {photo && (
        <figure>
          <img src={photo} alt="" />
          <figcaption className="muted">Store photo</figcaption>
        </figure>
      )}
    </section>
  );
}
