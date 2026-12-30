// Checks panel (ADR 0010): what is wrong with the model, each problem a row
// that selects and frames the parts involved, plus one-click fastening.

import { AlertTriangle, Copy, Link2Off, Loader2, PackageX, RotateCw, Wrench, Unplug } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { Actions } from "./actions";
import type { Checker, IssueKind } from "./checks";

const KIND: Record<IssueKind, { label: string; icon: React.ReactNode }> = {
  collision: { label: "Collisions", icon: <AlertTriangle size={16} /> },
  floating: { label: "Not attached", icon: <Unplug size={16} /> },
  turn: { label: "Can turn", icon: <RotateCw size={16} /> },
  unfastened: { label: "Holes without a screw", icon: <Link2Off size={16} /> },
  duplicate: { label: "Duplicates", icon: <Copy size={16} /> },
  kit: { label: "Beyond the kit", icon: <PackageX size={16} /> },
};
const ORDER: IssueKind[] = ["collision", "floating", "unfastened", "turn", "kit", "duplicate"];

export function useChecks(checker: Checker) {
  return useSyncExternalStore(checker.subscribe, checker.get);
}

export function ChecksPanel({ checker, actions }: { checker: Checker; actions: Actions }) {
  const s = useChecks(checker);
  const busy = s.running || s.colliding;
  return (
    <div className="checks">
      <div className="checks-head">
        <h3 className="panel-title">
          Checks{" "}
          <span className="muted">
            {busy ? (
              <>
                <Loader2 size={13} className="spin" /> checking…
              </>
            ) : s.issues.length ? (
              `${s.issues.length} to look at`
            ) : (
              "all good"
            )}
          </span>
        </h3>
        <button className="btn primary" onClick={() => void actions.fasten()} disabled={s.unfastened === 0} title="Put a screw and nut of the right length through every hole stack without one (only the selected parts' when some are selected)">
          <Wrench size={16} /> Fasten{s.unfastened ? ` (${s.unfastened})` : ""}
        </button>
      </div>
      {!busy && s.issues.length === 0 && <p className="muted checks-empty">No collisions, loose parts or open holes.</p>}
      {ORDER.map((kind) => {
        const list = s.issues.filter((i) => i.kind === kind);
        if (!list.length) return null;
        return (
          <section key={kind} className={`checks-group kind-${kind}`}>
            <h4>
              {KIND[kind].icon} {KIND[kind].label} <span className="muted">{list.length}</span>
            </h4>
            <ul>
              {list.slice(0, 200).map((i) => (
                <li key={i.id}>
                  <button className="checks-row" onClick={() => actions.showIssue(i.tops)}>
                    {i.text}
                  </button>
                </li>
              ))}
              {list.length > 200 && <li className="muted">… and {list.length - 200} more</li>}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
