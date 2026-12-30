// What is selected: name, code, store page, size and exact position.

import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import * as THREE from "three";
import { getAssembly } from "../editor/model";
import { useEditor } from "../editor/store";
import { CATALOG_BASE, type Library } from "../library/library";
import { Thumb } from "./BomDialog";
import type { Core } from "./core";

const round = (v: number) => Math.round(v * 100) / 100 + 0;

export function Inspector({ core, library }: { core: Core; library: Library }) {
  const { store, view, actions } = core;
  const model = useEditor(store, (s) => s.model);
  const editing = useEditor(store, (s) => s.editing);
  const selection = useEditor(store, (s) => s.selection);
  if (!selection.size) return null;
  const items = getAssembly(model, editing).items.filter((i) => selection.has(i.id));
  const first = items[0];
  if (!first) return null;
  const one = items.length === 1;
  const part = one && first.type === "part" ? library.parts.get(first.part) : undefined;
  const product = part?.productCode ? library.products.get(part.productCode) : undefined;
  const title = !one ? `${items.length} items selected` : first.type === "part" ? (part?.name ?? first.part) : (model.submodels.find((s) => s.id === first.submodel)?.name ?? "Submodel");
  const box = view.boxOf(undefined, selection);
  const size = box.getSize(new THREE.Vector3());
  const at = box.getCenter(new THREE.Vector3()).setY(box.min.y);
  const move = (axis: "x" | "y" | "z") => (v: number) => {
    const d = new THREE.Vector3();
    d[axis] = v - at[axis];
    actions.moveSelection(d);
  };
  return (
    <section className="inspector" aria-label="Selection details">
      <div className="inspector-head">
        {part && <Thumb library={library} part={part.id} />}
        <div>
          <strong>{title}</strong>
          {part && <span className="code">{part.productCode ?? part.id}</span>}
          {product && part?.productCode && (
            <a href={`${CATALOG_BASE}#item/${encodeURIComponent(part.productCode)}`} target="_blank" rel="noopener">
              View in store <ExternalLink size={12} aria-hidden />
            </a>
          )}
          {part && !product && library.catalog !== "none" && <span className="muted">Not sold in the store</span>}
        </div>
      </div>
      {!box.isEmpty() && (
        <>
          <div className="inspector-fields">
            <Num label="X" title="Centre, left to right (mm)" value={at.x} onChange={move("x")} />
            <Num label="Height" title="Lowest point above the ground (mm)" value={at.y} onChange={move("y")} />
            <Num label="Z" title="Centre, back to front (mm)" value={at.z} onChange={move("z")} />
          </div>
          <p className="muted inspector-size">
            Size {round(size.x)} × {round(size.y)} × {round(size.z)} mm
          </p>
        </>
      )}
    </section>
  );
}

function Num({ label, title, value, onChange }: { label: string; title: string; value: number; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(round(value)));
  useEffect(() => setText(String(round(value))), [value]);
  const commit = () => {
    const v = Number(text);
    if (text.trim() && Number.isFinite(v) && round(v) !== round(value)) onChange(v);
    else setText(String(round(value)));
  };
  return (
    <label title={title}>
      <span>{label}</span>
      <input className="field" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
    </label>
  );
}
