// Instructions mode (ADR 0012): step through the model as it is built and
// rearrange the steps ("Build order"), then preview and adjust the printed
// pages ("Pages") and export them as a PDF booklet.

import { Boxes, Camera, ChevronLeft, ChevronRight, Combine, FileDown, Redo2, Rotate3d, Split, Undo2, Wand2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as THREE from "three";
import { type Booklet, getAssembly, MAIN, setBooklet, setSteps, type Step } from "../editor/model";
import { mergeWithPrevious, moveItems, moveItemsTo, moveStep, numbersOf, splitStep, submodelOrder } from "../editor/steps";
import { type EditorStore, useEditor } from "../editor/store";
import type { Library } from "../library/library";
import type { Viewport } from "../viewport/Viewport";
import type { Controller } from "../viewport/controller";
import type { Actions } from "./actions";
import { Thumb } from "./BomDialog";
import { bookInput, BookPictures, type Section } from "./book";
import { layoutBook } from "./bookPages";
import { BookPreview, FIRST_VIEW } from "./BookPreview";
import { PageSettings } from "./PageSettings";
import { bookOf, type CalloutEntry, calloutOf, DEFAULT_VIEW, type ResolvedSteps, stepsOf, turnsAt, visibleAt } from "./instructions";

export interface InstrView {
  assembly: string;
  visible: ReadonlySet<string>;
  highlight: ReadonlySet<string>;
}

interface Props {
  store: EditorStore;
  view: Viewport;
  ctl: Controller;
  actions: Actions;
  instr: { current: InstrView | null };
  library: Library;
  onClose: () => void;
  notify: (text: string, kind?: "info" | "error") => void;
}

export function InstructionsPanel({ store, view, ctl, actions, instr, library, onClose, notify }: Props) {
  const model = useEditor(store, (s) => s.model);
  const selection = useEditor(store, (s) => s.selection);
  const [assembly, setAssembly] = useState(MAIN);
  const [index, setIndex] = useState(0);
  const [resolved, setResolved] = useState<ResolvedSteps | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [tab, setTab] = useState<"build" | "pages">("build");
  const [sections, setSections] = useState<Section[] | null>(null);
  const [draft, setDraft] = useState<{ step: number; patch: Partial<Step> } | null>(null);
  const [page, setPage] = useState(0);
  const pictures = useMemo(() => new BookPictures(view, library), [view, library]);
  const framed = useRef("");
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  // Enter and leave the mode: nothing moves, selection starts empty.
  useEffect(() => {
    ctl.cancel();
    ctl.locked = true;
    store.setTool("select");
    store.select([]);
    return () => {
      ctl.locked = false;
      instr.current = null;
      store.select([]);
      ctl.refresh();
      view.frame();
    };
  }, [ctl, store, view, instr]);

  const assemblies = useMemo(() => {
    const used = submodelOrder(model, MAIN, (id) => (getAssembly(model, id).steps ?? [{ items: getAssembly(model, id).items.map((it) => it.id) }]));
    return [MAIN, ...used];
  }, [model]);
  const current = assemblies.includes(assembly) ? assembly : MAIN;

  useEffect(() => {
    let alive = true;
    void stepsOf(model, current, library).then(
      (r) => alive && setResolved(r),
      (e: Error) => notifyRef.current(`Could not work out the steps: ${e.message}`, "error"),
    );
    return () => {
      alive = false;
    };
  }, [model, current, library]);

  // ---- Pages: every step of the booklet, counted through ----
  useEffect(() => {
    if (tab !== "pages") return;
    let alive = true;
    void bookOf(model, library).then(
      (s) => {
        if (!alive) return;
        setSections(s);
        setDraft(null);
      },
      (e: Error) => notifyRef.current(`Could not lay out the pages: ${e.message}`, "error"),
    );
    return () => {
      alive = false;
    };
  }, [model, library, tab]);
  const flat = useMemo(() => (sections ?? []).flatMap((s) => s.steps.map((_, i) => ({ assembly: s.assembly, index: i }))), [sections]);
  const shown = useMemo(() => {
    const at = draft && flat[draft.step];
    if (!sections || !at) return sections ?? [];
    return sections.map((s) => (s.assembly === at.assembly ? { ...s, steps: s.steps.map((st, i) => (i === at.index ? { ...st, ...draft.patch } : st)) } : s));
  }, [sections, draft, flat]);
  const pages = useMemo(() => (shown.length ? layoutBook(bookInput(model, library, shown)) : []), [shown, model, library]);

  const steps = resolved?.steps ?? [];
  const at = Math.min(index, Math.max(0, steps.length - 1));
  const step: Step | undefined = steps[at];

  // Show the parts up to this step, the new ones tinted; frame when the step changes.
  useEffect(() => {
    if (!resolved) return;
    const visible = visibleAt(steps, at);
    instr.current = { assembly: current, visible, highlight: new Set(step?.items ?? []) };
    ctl.refresh();
    const key = `${current}:${at}`;
    if (framed.current !== key) {
      framed.current = key;
      view.frame(view.boxOf(undefined, visible), step?.view ? new THREE.Vector3(...step.view) : DEFAULT_VIEW);
    }
  }, [resolved, steps, at, step, current, instr, ctl, view]);

  const chosenStep = flat.findIndex((f) => f.assembly === current && f.index === at);
  const pageOf = (n: number) => pages.findIndex((p) => p.els.some((e) => e.step === n));
  // The page follows the step; the cover and parts pages can be looked at too.
  const pageOfStep = pageOf(chosenStep);
  useEffect(() => {
    if (tab === "pages" && pageOfStep >= 0) setPage(pageOfStep);
  }, [tab, chosenStep, pageOfStep]);
  const chooseStep = (n: number) => {
    const f = flat[n];
    if (f) (setAssembly(f.assembly), setIndex(f.index));
  };
  const choosePage = (i: number) => {
    const to = Math.max(0, Math.min(pages.length - 1, i));
    setPage(to);
    const first = pages[to]?.els.find((e) => e.step !== undefined)?.step;
    if (first !== undefined && pageOfStep !== to) chooseStep(first);
  };
  const clean = (s: Step) => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as unknown as Step;
  const patchStep = (n: number, patch: Partial<Step>) => {
    const f = flat[n];
    const list = f && sections?.find((s) => s.assembly === f.assembly)?.steps;
    if (list) store.edit((m) => setSteps(m, f.assembly, list.map((s, i) => (i === f.index ? clean({ ...s, ...patch }) : s))));
  };
  const itemsOf = (c: CalloutEntry) => {
    const items = getAssembly(model, current).items;
    return new Set(items.filter((it) => (c.kind === "part" ? it.type === "part" && it.part === c.id : it.type === "submodel" && it.submodel === c.id)).map((it) => it.id));
  };

  const go = (i: number) => setIndex(Math.max(0, Math.min(steps.length - 1, i)));
  const edit = (fn: (s: Step[]) => Step[]) => store.edit((m) => setSteps(m, current, fn(steps)));
  const chosen = new Set([...selection].filter((id) => step?.items.includes(id)));

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest("input, select, textarea")) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === "ArrowRight" || e.key === "PageDown") go(at + 1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") go(at - 1);
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(steps.length - 1);
      else if (e.key === "Escape") onClose();
      else if (mod && e.key.toLowerCase() === "z") (e.shiftKey ? actions.redo : actions.undo)();
      else if (mod && e.key.toLowerCase() === "y") actions.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const exportPdf = async () => {
    setProgress("Preparing…");
    try {
      const { exportInstructionsPdf } = await import("./instructionsPdf");
      await exportInstructionsPdf(model, library, pictures, (t) => setProgress(t));
    } catch (e) {
      notify(`PDF export failed: ${(e as Error).message}`, "error");
    } finally {
      setProgress(null);
    }
  };

  const callout = step ? calloutOf(model, current, step, library) : [];
  const nameOf = (id: string) => (id === MAIN ? "Main model" : getAssembly(model, id).name);

  return (
    <div className="instr" aria-label="Instructions">
      {tab === "pages" &&
        createPortal(
          <BookPreview model={model} sections={shown} pictures={pictures} pages={pages} page={Math.min(page, Math.max(0, pages.length - 1))} setPage={choosePage} step={chosenStep} setStep={chooseStep} stepAt={(n) => sections?.find((s) => s.assembly === flat[n]?.assembly)?.steps[flat[n]!.index]} setDraft={setDraft} patch={patchStep} />,
          view.canvas.parentElement!,
        )}
      <div className="segmented" role="group" aria-label="Instructions view">
        <button aria-pressed={tab === "build"} onClick={() => setTab("build")}>
          Build order
        </button>
        <button aria-pressed={tab === "pages"} onClick={() => setTab("pages")} disabled={!steps.length}>
          Pages
        </button>
      </div>
      <div className="instr-head">
        {assemblies.length > 1 ? (
          <select value={current} onChange={(e) => (setAssembly(e.target.value), setIndex(0))} aria-label="Assembly">
            {assemblies.map((id) => (
              <option key={id} value={id}>
                {id === MAIN ? "Main model" : `Submodel: ${nameOf(id)}`}
              </option>
            ))}
          </select>
        ) : (
          <strong>Building steps</strong>
        )}
      </div>
      <div className="instr-nav">
        <button className="icon-btn" onClick={() => go(at - 1)} disabled={at <= 0} aria-label="Previous step">
          <ChevronLeft size={22} />
        </button>
        <span className="instr-count" data-testid="step-count">
          {resolved ? (steps.length ? `Step ${at + 1} / ${steps.length}` : "No parts yet") : "Working out steps…"}
        </span>
        <button className="icon-btn" onClick={() => go(at + 1)} disabled={at >= steps.length - 1} aria-label="Next step">
          <ChevronRight size={22} />
        </button>
      </div>
      {steps.length > 1 && <input className="instr-slider" type="range" min={0} max={steps.length - 1} value={at} onChange={(e) => go(Number(e.target.value))} aria-label="Step" />}
      {tab === "pages" && step && (
        <PageSettings
          key={`${current}:${at}`}
          step={step}
          number={numbersOf(steps)[at]!}
          numbers={numbersOf(steps)}
          index={at}
          turn={turnsAt(steps, at)}
          callout={callout}
          library={library}
          booklet={model.booklet ?? {}}
          modelName={model.name || "Untitled"}
          patch={(patch) => edit((s) => s.map((st, i) => (i === at ? clean({ ...st, ...patch }) : st)))}
          angleOnward={() => edit((s) => s.map((st, i) => (i > at ? { ...st, view: step.view ?? FIRST_VIEW } : st)))}
          moveEntry={(c, target) => (edit((s) => moveItemsTo(s, at, itemsOf(c), target)), notify(`Moved ${c.name} to step ${numbersOf(steps)[target]}`))}
          moveStep={(dir) => (edit((s) => moveStep(s, at, dir)), go(at + dir))}
          setBooklet={(patch: Booklet) => store.edit((m) => setBooklet(m, patch))}
        />
      )}
      {tab === "build" && (
        <>
      {turnsAt(steps, at) && (
        <p className="instr-turn">
          <Rotate3d size={18} aria-hidden /> Turn the model to match this view
        </p>
      )}
      <div className="instr-callout" aria-label="Parts in this step">
        {callout.map((c) => (
          <div key={`${c.kind}:${c.id}`} className="instr-part" title={c.name}>
            {c.kind === "part" ? <Thumb library={library} part={c.id} /> : <span className="bom-thumb instr-sub"><Boxes size={22} /></span>}
            <span className="instr-qty">{c.count}×</span>
            <span className="instr-name">{c.name}</span>
          </div>
        ))}
      </div>
      <div className="instr-tools">
        <button className="btn" onClick={() => (edit((s) => mergeWithPrevious(s, at)), go(at - 1))} disabled={at <= 0} title="Put this step's parts into the step before">
          <Combine size={16} /> Merge with previous
        </button>
        <button className="btn" onClick={() => (edit((s) => splitStep(s, at, chosen)), go(at + 1))} disabled={!chosen.size || chosen.size === step?.items.length} title="Select parts of this step to move them into a new step after it">
          <Split size={16} /> Split off selected
        </button>
        <button className="btn" onClick={() => edit((s) => moveItems(s, at, chosen, -1))} disabled={!chosen.size || at <= 0}>
          Selected to previous
        </button>
        <button className="btn" onClick={() => edit((s) => moveItems(s, at, chosen, 1))} disabled={!chosen.size || at >= steps.length - 1}>
          Selected to next
        </button>
        <button className="btn" onClick={() => edit((s) => s.map((st, i) => (i === at ? { ...st, view: view.viewDirection().toArray().map((v) => Math.round(v * 1000) / 1000) as [number, number, number] } : st)))} disabled={!step} title="Show this step from the current camera angle">
          <Camera size={16} /> Keep this view
        </button>
        <button className="btn" onClick={() => store.edit((m) => setSteps(m, current, null))} disabled={!resolved?.stored} title="Forget the arrangement and order the steps automatically">
          <Wand2 size={16} /> Automatic steps
        </button>
      </div>
      {resolved?.added ? <p className="palette-note">Parts added after you arranged the steps are in the last step ({resolved.added}).</p> : null}
      <ol className="instr-list">
        {steps.map((s, i) => (
          <li key={i} className={i === at ? "active" : ""}>
            <button onClick={() => go(i)}>
              Step {i + 1} <span className="muted">{s.items.length === 1 ? "1 item" : `${s.items.length} items`}</span>
            </button>
          </li>
        ))}
      </ol>
        </>
      )}
      <div className="instr-foot">
        <button className="btn primary" onClick={() => void exportPdf()} disabled={!!progress || !steps.length}>
          <FileDown size={16} /> {progress ?? "Export PDF"}
        </button>
        <button className="btn" onClick={onClose}>
          <X size={16} /> Done
        </button>
      </div>
    </div>
  );
}

/** The top bar while instructions are open. */
export function InstructionsBar({ store, actions, onClose }: { store: EditorStore; actions: Actions; onClose: () => void }) {
  const name = useEditor(store, (s) => s.model.name);
  const canUndo = useEditor(store, (s) => s.canUndo);
  const canRedo = useEditor(store, (s) => s.canRedo);
  return (
    <header className="topbar">
      <button className="icon-btn" onClick={onClose} aria-label="Back to building" title="Back to building (Esc)">
        <ChevronLeft size={22} />
      </button>
      <strong className="instr-title">Instructions for {name || "Untitled"}</strong>
      <span className="spacer" />
      <button className="icon-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo} onClick={actions.undo}>
        <Undo2 size={18} />
      </button>
      <button className="icon-btn" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={!canRedo} onClick={actions.redo}>
        <Redo2 size={18} />
      </button>
    </header>
  );
}
