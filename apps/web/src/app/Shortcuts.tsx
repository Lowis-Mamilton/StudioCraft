// Mouse and keyboard reference.

import { X } from "lucide-react";
import { useEffect } from "react";

const GROUPS: { title: string; rows: [keys: string, what: string][] }[] = [
  {
    title: "View",
    rows: [
      ["Right drag", "Orbit"],
      ["Middle drag", "Pan"],
      ["Wheel", "Zoom"],
      ["F", "Zoom to the selection, or everything"],
      ["1 2 3 4", "Angled, front, right and top view"],
    ],
  },
  {
    title: "While placing or dragging",
    rows: [
      ["R / Shift+R", "Turn right / left"],
      ["F", "Tip over"],
      ["C", "Next connector"],
      ["Hold Ctrl", "Let snapping turn the part"],
      ["Hold Alt", "No snapping"],
      ["Shift+click", "Place and keep going"],
      ["Esc", "Cancel"],
    ],
  },
  {
    title: "File",
    rows: [
      ["Ctrl+S", "Save"],
      ["Ctrl+Shift+S", "Save as"],
      ["Ctrl+O", "Open"],
      ["L", "Parts list"],
      ["?", "This list"],
    ],
  },
  {
    title: "Edit",
    rows: [
      ["Q W E", "Select, move, rotate"],
      ["Arrow keys", "Move the selection one hole (8 mm)"],
      ["Page Up / Down", "Move it up or down"],
      ["Shift+arrow", "Move it 1 mm"],
      ["R", "Turn the selection"],
      ["B", "Fasten lined-up holes"],
      ["Ctrl+D", "Duplicate"],
      ["Ctrl+C / Ctrl+V", "Copy / paste"],
      ["Del", "Delete"],
      ["Ctrl+Z / Ctrl+Y", "Undo / redo"],
    ],
  },
  {
    title: "Organise",
    rows: [
      ["G / Shift+G", "Group / ungroup"],
      ["Ctrl+G", "Make submodel"],
      ["H / Shift+H", "Hide / show all"],
      ["I", "Isolate"],
      ["Ctrl+A", "Select all"],
    ],
  },
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal shortcuts" role="dialog" aria-modal="true" aria-label="Shortcuts" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>Mouse and keyboard</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close shortcuts" autoFocus>
            <X size={20} />
          </button>
        </header>
        <div className="shortcuts-body">
          {GROUPS.map((g) => (
            <section key={g.title}>
              <h3>{g.title}</h3>
              <dl>
                {g.rows.map(([keys, what]) => (
                  <div key={keys}>
                    <dt>
                      <kbd>{keys}</kbd>
                    </dt>
                    <dd>{what}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
