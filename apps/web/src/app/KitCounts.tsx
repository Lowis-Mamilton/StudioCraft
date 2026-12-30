// How many of each part the person's own box of a set holds (ADR 0011).

import { X } from "lucide-react";
import { useEffect } from "react";
import { type Kit, setOwnCount, useOwnCounts } from "../library/kits";
import type { Library } from "../library/library";
import { Thumb } from "./BomDialog";

export function KitCounts({ kit, library, onClose }: { kit: Kit; library: Library; onClose: () => void }) {
  const own = useOwnCounts()[kit.id] ?? {};
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal kit-counts" role="dialog" aria-modal="true" aria-label="Set quantities" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <div>
            <h2>What's in your box</h2>
            <p className="muted">Enter how many of each part you have. The parts panel then shows what is left, and Checks warns when the model needs more. Leave a part empty for no limit. Your numbers stay on this device.</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="Close set quantities">
            <X size={20} />
          </button>
        </header>
        <ul className="kit-rows">
          {kit.parts.map((p) => {
            const name = library.parts.get(p.part)?.name ?? p.part;
            return (
              <li key={p.part}>
                <label>
                  <Thumb library={library} part={p.part} />
                  <span className="kit-name">
                    {name} <span className="code">{p.part}</span>
                  </span>
                  <input
                    className="field"
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    aria-label={`Quantity of ${name}`}
                    placeholder={p.qty === null ? "" : String(p.qty)}
                    value={own[p.part] ?? ""}
                    onChange={(e) => setOwnCount(kit.id, p.part, e.target.value === "" ? null : Math.max(0, Math.floor(Number(e.target.value)) || 0))}
                  />
                </label>
              </li>
            );
          })}
        </ul>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
