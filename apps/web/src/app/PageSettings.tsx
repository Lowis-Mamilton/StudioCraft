// Settings of the chosen step's print and of the whole booklet (ADR 0012).

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Boxes, Eye, EyeOff, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import type { Booklet, Step } from "../editor/model";
import type { Library } from "../library/library";
import { FIRST_VIEW, turnView } from "./BookPreview";
import { BOOK_DEFAULTS } from "./bookPages";
import { Thumb } from "./BomDialog";
import { type CalloutEntry, calloutKey } from "./instructions";

/** A text field that changes the model when you leave it or press Enter, so typing is one undo step. */
function Field({ value, onCommit, area, ...rest }: { value: string; onCommit: (v: string) => void; area?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value">) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => text !== value && onCommit(text);
  if (area) return <textarea className="field" rows={2} value={text} aria-label={rest["aria-label"]} placeholder={rest.placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} />;
  return <input className="field" {...rest} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

const VIEWS: [string, [number, number, number]][] = [
  ["Angled", FIRST_VIEW],
  ["Front", [0, 0.001, 1]],
  ["Right", [1, 0.001, 0]],
  ["Back", [0, 0.001, -1]],
  ["Left", [-1, 0.001, 0]],
  ["Top", [0, 1, 0.001]],
  ["Bottom", [0, -1, 0.001]],
];

const whole = (v: string) => (/^\d+$/.test(v.trim()) ? Math.min(9999, Number(v)) : null);

interface Props {
  step: Step;
  number: number;
  turn: boolean;
  callout: CalloutEntry[];
  /** Printed numbers of the steps in this assembly. */
  numbers: number[];
  index: number;
  library: Library;
  booklet: Booklet;
  modelName: string;
  patch: (patch: Partial<Step>) => void;
  angleOnward: () => void;
  moveEntry: (entry: CalloutEntry, target: number) => void;
  moveStep: (dir: -1 | 1) => void;
  setBooklet: (patch: Booklet) => void;
}

export function PageSettings({ step, number, turn, callout, numbers, index, library, booklet, modelName, patch, angleOnward, moveEntry, moveStep, setBooklet }: Props) {
  const view = step.view ?? FIRST_VIEW;
  const set = { ...BOOK_DEFAULTS, ...booklet };
  const setCount = (c: CalloutEntry, n: number | null) => {
    const { [calloutKey(c)]: _old, ...rest } = step.parts ?? {};
    const parts = n === null || n === c.count ? rest : { ...rest, [calloutKey(c)]: n };
    patch({ parts: Object.keys(parts).length ? parts : undefined });
  };
  const styled = step.number !== undefined || step.view || step.zoom || step.shift || step.parts || step.note || step.turn !== undefined || step.move;
  return (
    <div className="page-settings">
      <section aria-label="This step">
        <div className="ps-row">
          <label htmlFor="ps-number">Step number</label>
          <Field id="ps-number" inputMode="numeric" value={String(number)} onCommit={(v) => patch({ number: whole(v) ?? undefined })} />
          <button className="icon-btn" onClick={() => moveStep(-1)} disabled={index <= 0} aria-label="Do this step earlier" title="Do this step earlier">
            <ArrowUp size={18} />
          </button>
          <button className="icon-btn" onClick={() => moveStep(1)} disabled={index >= numbers.length - 1} aria-label="Do this step later" title="Do this step later">
            <ArrowDown size={18} />
          </button>
        </div>

        <h3>Angle</h3>
        <div className="ps-row">
          <select className="field" aria-label="View from" value="" onChange={(e) => patch({ view: VIEWS.find(([n]) => n === e.target.value)![1] })}>
            <option value="" disabled>
              View from…
            </option>
            {VIEWS.map(([n]) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          {(
            [
              ["Turn left", ArrowLeft, -15, 0],
              ["Turn right", ArrowRight, 15, 0],
              ["Look from higher", ArrowUp, 0, 15],
              ["Look from lower", ArrowDown, 0, -15],
            ] as const
          ).map(([label, Icon, right, up]) => (
            <button key={label} className="icon-btn" onClick={() => patch({ view: turnView(view, right, up) })} aria-label={label} title={`${label} (15°)`}>
              <Icon size={18} />
            </button>
          ))}
        </div>
        <button className="btn" onClick={angleOnward} disabled={index >= numbers.length - 1}>
          Use this angle for all later steps
        </button>
        <label className="ps-row">
          <span>Picture size</span>
          <input type="range" min={0.4} max={2.5} step={0.05} value={step.zoom ?? 1} onChange={(e) => patch({ zoom: Number(e.target.value) === 1 ? undefined : Number(e.target.value) })} />
        </label>
        <label className="ps-check">
          <input type="checkbox" checked={turn} onChange={(e) => patch({ turn: e.target.checked })} /> Print “Turn the model”
        </label>

        <h3>Parts needed</h3>
        <ul className="ps-parts">
          {callout.map((c) => {
            const shown = step.parts?.[calloutKey(c)] ?? c.count;
            return (
              <li key={calloutKey(c)} className={shown ? "" : "off"}>
                {c.kind === "part" ? <Thumb library={library} part={c.id} /> : <span className="bom-thumb instr-sub"><Boxes size={22} /></span>}
                <span className="ps-name" title={c.name}>{c.name}</span>
                <Field inputMode="numeric" aria-label={`Quantity of ${c.name}`} value={String(shown)} onCommit={(v) => setCount(c, whole(v))} />
                <button className="icon-btn" onClick={() => setCount(c, shown ? 0 : null)} aria-label={shown ? `Leave out ${c.name}` : `Show ${c.name}`} title={shown ? "Leave out of the box" : "Show in the box"}>
                  {shown ? <Eye size={18} /> : <EyeOff size={18} />}
                </button>
                <select className="field" aria-label={`Step for ${c.name}`} value={index} onChange={(e) => moveEntry(c, Number(e.target.value))}>
                  {numbers.map((n, i) => (
                    <option key={i} value={i}>
                      {i === index ? "In this step" : `Move to step ${n}`}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>

        <h3>Note</h3>
        <Field area aria-label="Note" placeholder="Printed under the picture" value={step.note ?? ""} onCommit={(v) => patch({ note: v.trim() || undefined })} />
        <button className="btn" disabled={!styled} onClick={() => patch({ number: undefined, view: undefined, zoom: undefined, shift: undefined, parts: undefined, note: undefined, turn: undefined, move: undefined })}>
          <RotateCcw size={16} /> Reset this step’s page
        </button>
      </section>

      <section aria-label="Booklet">
        <h2>Whole booklet</h2>
        <label className="ps-line">
          Title
          <Field value={booklet.title ?? modelName} onCommit={(v) => setBooklet({ title: v.trim() === modelName ? undefined : v.trim() || undefined })} />
        </label>
        <label className="ps-line">
          Text on the cover
          <Field value={booklet.subtitle ?? ""} placeholder="Pieces and steps" onCommit={(v) => setBooklet({ subtitle: v.trim() || undefined })} />
        </label>
        <div className="ps-pair">
          <label className="ps-line">
            Steps per page
            <select className="field" value={set.perPage} onChange={(e) => setBooklet({ perPage: Number(e.target.value) as 1 | 2 | 4 })}>
              <option>1</option>
              <option>2</option>
              <option>4</option>
            </select>
          </label>
          <label className="ps-line">
            Paper
            <select className="field" value={set.paper} onChange={(e) => setBooklet({ paper: e.target.value as "a4" | "letter" })}>
              <option value="a4">A4</option>
              <option value="letter">Letter</option>
            </select>
          </label>
        </div>
        {(
          [
            ["cover", "Cover page"],
            ["partsList", "Parts page"],
            ["codes", "Part codes in the steps"],
            ["highlight", "Tint the new parts"],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className="ps-check">
            <input type="checkbox" checked={set[k]} onChange={(e) => setBooklet({ [k]: e.target.checked })} /> {label}
          </label>
        ))}
      </section>
    </div>
  );
}
