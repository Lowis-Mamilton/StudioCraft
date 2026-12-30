// The builder: one editor core and 3D view, arranged for desktop, tablet or
// phone (ADR 0007).

import {
  BoxSelect,
  Boxes,
  Aperture,
  BookOpen,
  ClipboardList,
  Check,
  Copy,
  EyeOff,
  FilePlus,
  FlipVertical2,
  Focus,
  FileInput,
  FolderOpen,
  Group,
  Info,
  Layers,
  Menu,
  Move3d,
  MousePointer2,
  Package,
  Redo2,
  RotateCcw,
  RotateCw,
  Rotate3d,
  Save,
  ScanEye,
  Shuffle,
  Trash2,
  Undo2,
  Ungroup,
  Wrench,
  X,
  ShieldCheck,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { kitUsage } from "../library/kits";
import { BomDialog } from "./BomDialog";
import { type InstrView, InstructionsBar, InstructionsPanel } from "./InstructionsPanel";

// The path tracer is big; it loads when Render is first opened (ADR 0009).
const RenderDialog = lazy(() => import("../render/RenderDialog"));
import type { Library, LibraryPart } from "../library/library";
import { ensureConnectors } from "../library/library";
import { flatten, getAssembly, MAIN, partCount } from "../editor/model";
import { readAutosave, writeAutosave } from "../editor/persist";
import { EditorStore, type Tool, useEditor } from "../editor/store";
import { Controller } from "../viewport/controller";
import { Viewport } from "../viewport/Viewport";
import { Actions } from "./actions";
import { Checker } from "./checks";
import { ChecksPanel, useChecks } from "./ChecksPanel";
import { buildBench, measureFps } from "./bench";
import { currentLayout, isTouchLayout, type Layout, useLandscape, useLayout } from "./layout";
import { ModelTree } from "./ModelTree";
import { Palette } from "./Palette";
import { TapButton } from "./TapButton";
import { useCoreVersion } from "../useCoreVersion";

interface Core {
  store: EditorStore;
  view: Viewport;
  ctl: Controller;
  actions: Actions;
  checker: Checker;
  /** What instructions mode shows instead of the edited assembly (ADR 0012). */
  instr: { current: InstrView | null };
}

type Panel = "none" | "parts" | "model" | "checks" | "menu" | "bom";

declare global {
  interface Window {
    __sc?: Core & { library: Library; measureFps: (ms?: number) => ReturnType<typeof measureFps> };
  }
}

export function Builder({ library }: { library: Library }) {
  const layout = useLayout();
  const landscape = useLandscape();
  const host = useRef<HTMLDivElement>(null);
  const [core, setCore] = useState<Core | null>(null);
  const [toast, setToast] = useState<{ text: string; kind: "info" | "error"; id: number } | null>(null);
  const [panel, setPanel] = useState<Panel>(() => homePanel(currentLayout()));
  const [rightTab, setRightTab] = useState<"model" | "checks">("model");
  const coreVersion = useCoreVersion();

  // The view and controller live as long as the page.
  useEffect(() => {
    const store = new EditorStore();
    const lod = currentLodChoice();
    const view = new Viewport(host.current!, library.parts, lod);
    const ctl = new Controller(view, store, library.parts);
    const notify = (text: string, kind: "info" | "error" = "info") => setToast({ text, kind, id: Date.now() });
    const actions = new Actions(store, view, ctl, notify);
    const checker = new Checker(store, library, view);
    actions.checker = checker;
    actions.ioParts = () => [...library.parts.values()];

    let flatCache: { model: unknown; editing: string; parts: ReturnType<typeof flatten> } | null = null;
    const instr: Core["instr"] = { current: null };
    const sync = () => {
      const s = store.get();
      const iv = instr.current;
      if (iv) {
        const key = `instructions:${iv.assembly}`;
        if (!flatCache || flatCache.model !== s.model || flatCache.editing !== key) flatCache = { model: s.model, editing: key, parts: flatten(s.model, iv.assembly) };
        const parts = flatCache.parts.map((p) => ({ ...p, hidden: !iv.visible.has(p.top) }));
        view.setState({ parts, selection: s.selection, hovered: ctl.hoveredItem(), isolate: null, overrides: new Map(), highlight: iv.highlight });
        return;
      }
      if (!flatCache || flatCache.model !== s.model || flatCache.editing !== s.editing) flatCache = { model: s.model, editing: s.editing, parts: flatten(s.model, s.editing) };
      view.setState({ parts: flatCache.parts, selection: s.selection, hovered: ctl.hoveredItem(), isolate: s.isolate, overrides: ctl.overrides() });
    };
    ctl.refresh = sync;
    const unsubscribe = store.subscribe(sync);

    // Connectors of parts in the model are needed for snapping onto them.
    let lastModel: unknown = null;
    const unsubConnectors = store.subscribe(() => {
      const m = store.get().model;
      if (m === lastModel) return;
      lastModel = m;
      void ensureConnectors(flatten(m, MAIN).map((p) => p.part)).then(() => view.requestRender());
    });

    // Automatic browser save, one second after the last change, and right
    // away when the page is left or hidden so a quick reload loses nothing.
    let timer = 0;
    let lastSaved: unknown = null;
    const saveNow = () => {
      clearTimeout(timer);
      timer = 0;
      const s = store.get();
      if (s.model === lastSaved) return;
      lastSaved = s.model;
      void writeAutosave({ model: s.model, fileName: s.fileName, dirty: s.dirty, savedAt: new Date().toISOString() }).catch((e) => console.warn("Autosave failed", e));
    };
    const unsubSave = store.subscribe(() => {
      if (store.get().model === lastSaved) return;
      clearTimeout(timer);
      timer = window.setTimeout(saveNow, 1000);
    });
    const flush = () => {
      if (timer) saveNow();
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHidden);

    const bench = new URLSearchParams(location.search).get("bench");
    if (bench) {
      store.load(buildBench(library, Number(bench) || 2000), null);
      setTimeout(() => view.frame(), 0);
    } else {
      void readAutosave().then((saved) => {
        if (saved && saved.model.main.items.length + saved.model.submodels.length > 0 && store.get().model.main.items.length === 0) {
          store.load(saved.model, saved.fileName, saved.dirty);
          lastSaved = saved.model;
          setTimeout(() => view.frame(), 0);
          notify("Restored your last session.");
        }
      });
    }
    sync();
    view.frame();

    const c = { store, view, ctl, actions, checker, instr };
    const orbit = () => {
      const target = view.controls.target.clone();
      const offset = view.camera.position.clone().sub(target);
      return (t: number) => {
        const a = t * Math.PI * 2;
        view.camera.position.set(target.x + offset.x * Math.cos(a) - offset.z * Math.sin(a), target.y + offset.y, target.z + offset.x * Math.sin(a) + offset.z * Math.cos(a));
        view.camera.lookAt(target);
      };
    };
    window.__sc = { ...c, library, measureFps: (ms = 3000) => measureFps(() => view.renderNow(), orbit(), ms) };
    setCore(c);
    return () => {
      unsubscribe();
      unsubConnectors();
      unsubSave();
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHidden);
      clearTimeout(timer);
      checker.dispose();
      ctl.dispose();
      view.dispose();
    };
  }, [library]);

  const openBom = useMemo(() => () => setBomOpen(true), []);
  const [instrOpen, setInstrOpen] = useState(false);
  const openInstr = useMemo(() => () => setInstrOpen(true), []);
  const [renderOpen, setRenderOpen] = useState(false);
  const openRender = useMemo(() => () => setRenderOpen(true), []);
  useKeyboard(instrOpen ? null : core, openBom);

  // Drop a .scft (or Studio .io) file anywhere to open it.
  useEffect(() => {
    if (!core) return;
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      e.preventDefault();
      void core.actions.openDropped(f);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [core]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.kind === "error" ? 6000 : 2500);
    return () => clearTimeout(t);
  }, [toast]);

  // Turning the device or resizing the window can change the layout.
  const shownLayout = useRef(layout);
  useEffect(() => {
    if (shownLayout.current === layout) return;
    shownLayout.current = layout;
    setPanel(homePanel(layout));
  }, [layout]);

  const touch = isTouchLayout(layout);
  // One place in the page for the instructions panel, so turning the device keeps the step.
  const instrBeside = layout === "desktop" || (layout === "tablet" && landscape);
  const [bomOpen, setBomOpen] = useState(false);
  const model = useEditorMaybe(core, (s) => s.model);
  const kitId = model?.kit ?? null;
  const usage = useMemo(() => {
    const kit = kitId ? library.kits.find((k) => k.id === kitId) : undefined;
    return kit && model ? kitUsage(kit, flatten(model, MAIN).map((p) => p.part)) : null;
  }, [kitId, model, library]);

  const pick = (part: LibraryPart, e: React.PointerEvent) => {
    if (!core) return;
    if (touch) {
      if (layout === "phone") setPanel("none");
      void core.ctl.placePart(part.id, { touch: true });
      return;
    }
    // Desktop: the part follows the pointer; releasing over the view after a drag drops it.
    const start = { x: e.clientX, y: e.clientY };
    void core.ctl.placePart(part.id, { keepPlacing: e.shiftKey });
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointerup", up);
      const moved = Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6;
      if (moved && ev.target === core.view.canvas) core.ctl.dropAt(ev.clientX, ev.clientY);
    };
    window.addEventListener("pointerup", up);
  };

  const notifyToast = (text: string, kind: "info" | "error" = "info") => setToast({ text, kind, id: Date.now() });
  const closeInstr = () => setInstrOpen(false);
  const instrPanel = core && instrOpen && (
    <InstructionsPanel store={core.store} view={core.view} ctl={core.ctl} actions={core.actions} instr={core.instr} library={library} onClose={closeInstr} notify={notifyToast} />
  );

  return (
    <div className={`app layout-${layout} ${instrOpen ? `instr-mode ${instrBeside ? "instr-beside" : "instr-below"}` : ""}`}>
      {core && (instrOpen ? <InstructionsBar store={core.store} actions={core.actions} onClose={closeInstr} /> : <TopBar core={core} layout={layout} panel={panel} setPanel={setPanel} openBom={openBom} openInstr={openInstr} openRender={openRender} />)}
      <div className="main">
        {instrPanel && <aside className="side instr-side">{instrPanel}</aside>}
        {core && !instrOpen && (layout === "desktop" || panel === "parts") && (
          <aside className={`side side-left ${layout !== "desktop" ? "drawer" : ""}`}>
            {layout !== "desktop" && <DrawerHeader title="Parts" onClose={() => setPanel("none")} />}
            <Palette library={library} touch={touch} onPick={pick} kitId={kitId} usage={usage} onKit={core.actions.setKit} />
          </aside>
        )}
        <div className="viewport" ref={host}>
          {core && <BoxOverlay ctl={core.ctl} />}
          {core && touch && !instrOpen && <EditingChip core={core} />}
          {core && !instrOpen && <PlacementBar core={core} touch={touch} />}
          {core && touch && !instrOpen && <SelectionBar core={core} layout={layout} />}
        </div>
        {core && !instrOpen && (layout === "desktop" || panel === "model" || panel === "checks") && (
          <aside className={`side side-right ${layout !== "desktop" ? "drawer" : ""}`}>
            {layout !== "desktop" && <DrawerHeader title={panel === "checks" ? "Checks" : "Model"} onClose={() => setPanel("none")} />}
            {layout === "desktop" && <RightTabs core={core} tab={rightTab} setTab={setRightTab} />}
            {(layout === "desktop" ? rightTab === "checks" : panel === "checks") ? (
              <ChecksPanel checker={core.checker} actions={core.actions} />
            ) : (
              <ModelTree store={core.store} actions={core.actions} library={library} touch={touch} />
            )}
          </aside>
        )}
      </div>
      {core && layout === "desktop" && !instrOpen && <StatusBar core={core} />}
      {core && layout === "phone" && !instrOpen && <PhoneBar core={core} panel={panel} setPanel={setPanel} />}
      {core && panel === "menu" && <FileMenu core={core} close={() => setPanel("none")} openBom={openBom} openInstr={() => (setPanel("none"), openInstr())} openRender={openRender} />}
      {core && renderOpen && (
        <Suspense fallback={null}>
          <RenderDialog items={renderItems(core)} library={library} camera={core.view.camera} onClose={() => setRenderOpen(false)} fileName={core.store.get().model.name || "StudioCraft render"} />
        </Suspense>
      )}
      {core && bomOpen && <BomDialog store={core.store} library={library} onClose={() => setBomOpen(false)} notify={notifyToast} />}
      <span data-testid="core-version" hidden>
        {coreVersion}
      </span>
      {toast && (
        <div key={toast.id} className={`toast ${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}

/** Tablets have room for the parts beside the view; phones start with the view alone. */
const homePanel = (layout: Layout): Panel => (layout === "tablet" ? "parts" : "none");

function currentLodChoice() {
  const p = new URLSearchParams(location.search).get("lod");
  if (p) return p !== "0";
  return window.innerWidth < 1100 || !window.matchMedia("(pointer: fine)").matches;
}

function RightTabs({ core, tab, setTab }: { core: Core; tab: "model" | "checks"; setTab: (t: "model" | "checks") => void }) {
  return (
    <div className="side-tabs" role="tablist">
      <button role="tab" aria-selected={tab === "model"} className={tab === "model" ? "active" : ""} onClick={() => setTab("model")}>
        <Layers size={16} /> Model
      </button>
      <button role="tab" aria-selected={tab === "checks"} className={tab === "checks" ? "active" : ""} onClick={() => setTab("checks")}>
        <ShieldCheck size={16} /> Checks <ChecksBadge checker={core.checker} />
      </button>
    </div>
  );
}

function ChecksBadge({ checker }: { checker: Checker }) {
  const s = useChecks(checker);
  if (!s.issues.length) return null;
  const serious = s.issues.some((i) => i.kind === "collision" || i.kind === "floating");
  return <span className={`badge ${serious ? "bad" : ""}`}>{s.issues.length}</span>;
}

function DrawerHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="drawer-header">
      <strong>{title}</strong>
      <button className="icon-btn" onClick={onClose} aria-label={`Close ${title}`}>
        <X size={20} />
      </button>
    </div>
  );
}

/** Editor state before the core exists (first render) reads as undefined. */
function useEditorMaybe<T>(core: Core | null, pick: (s: ReturnType<EditorStore["get"]>) => T): T | undefined {
  return useSyncExternalStore(core?.store.subscribe ?? noSubscribe, () => (core ? pick(core.store.get()) : undefined));
}
const noSubscribe = () => () => {};

function useController<T>(ctl: Controller, pick: (s: ReturnType<Controller["get"]>) => T): T {
  return useSyncExternalStore(ctl.subscribe, () => pick(ctl.get()));
}

const TOOLS: { tool: Tool; label: string; icon: React.ReactNode; key: string }[] = [
  { tool: "select", label: "Select", icon: <MousePointer2 size={18} />, key: "Q" },
  { tool: "move", label: "Move", icon: <Move3d size={18} />, key: "W" },
  { tool: "rotate", label: "Rotate", icon: <Rotate3d size={18} />, key: "E" },
];

function TopBar({
  core,
  layout,
  panel,
  setPanel,
  openBom,
  openInstr,
  openRender,
}: {
  core: Core;
  layout: Layout;
  panel: string;
  setPanel: (p: Panel) => void;
  openBom: () => void;
  openInstr: () => void;
  openRender: () => void;
}) {
  const { store, actions } = core;
  const canUndo = useEditor(store, (s) => s.canUndo);
  const canRedo = useEditor(store, (s) => s.canRedo);
  const name = useEditor(store, (s) => s.model.name);
  const dirty = useEditor(store, (s) => s.dirty);
  const tool = useEditor(store, (s) => s.tool);
  const spinStep = useEditor(store, (s) => s.spinStep);
  const editing = useEditor(store, (s) => (s.editing === MAIN ? null : getAssembly(s.model, s.editing).name));
  const boxMode = useEditor(store, (s) => s.boxMode);
  const desktop = layout === "desktop";

  return (
    <header className="topbar">
      {!desktop ? (
        <button className="icon-btn" aria-label="Menu" onClick={() => setPanel(panel === "menu" ? "none" : "menu")}>
          <Menu size={22} />
        </button>
      ) : (
        <span className="brand">
          <Package size={20} /> <span className="brand-name">StudioCraft</span>
        </span>
      )}
      <input
        className="model-name"
        value={name}
        aria-label="Model name"
        onChange={(e) => store.rename(e.target.value)}
        title={dirty ? "Unsaved changes" : "Saved"}
      />
      {dirty && <span className="dirty-dot" title="Unsaved changes" />}
      {editing && desktop && (
        <button className="btn crumb" onClick={actions.backToMain} title="Back to the main model">
          <span className="crumb-name">Editing: {editing}</span> ✕
        </button>
      )}
      {desktop && (
        <div className="toolgroup">
          <button className="icon-btn" title="New (Ctrl+N)" aria-label="New" onClick={actions.newModel}>
            <FilePlus size={18} />
          </button>
          <button className="icon-btn" title="Open (Ctrl+O)" aria-label="Open" onClick={() => void actions.open()}>
            <FolderOpen size={18} />
          </button>
          <button className="icon-btn" title="Import a Studio 2.0 model (.io)" aria-label="Import Studio model" onClick={() => void actions.importStudio()}>
            <FileInput size={18} />
          </button>
          <button className="icon-btn" title="Save (Ctrl+S)" aria-label="Save" onClick={() => void actions.save()}>
            <Save size={18} />
          </button>
        </div>
      )}
      <div className="toolgroup">
        <button className="icon-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo} onClick={actions.undo}>
          <Undo2 size={18} />
        </button>
        <button className="icon-btn" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={!canRedo} onClick={actions.redo}>
          <Redo2 size={18} />
        </button>
      </div>
      {layout !== "phone" && (
        <div className="toolgroup" role="radiogroup" aria-label="Tool">
          {TOOLS.map((t) => (
            <button key={t.tool} className={`icon-btn ${tool === t.tool ? "active" : ""}`} title={`${t.label} (${t.key})`} aria-label={t.label} aria-pressed={tool === t.tool} onClick={() => store.setTool(t.tool)}>
              {t.icon}
            </button>
          ))}
          {layout === "tablet" && (
            <button className={`icon-btn ${boxMode ? "active" : ""}`} title="Box select" aria-label="Box select" aria-pressed={boxMode} onClick={() => store.setBoxMode(!boxMode)}>
              <BoxSelect size={18} />
            </button>
          )}
        </div>
      )}
      {layout === "desktop" && <EditButtons core={core} />}
      <div className="spacer" />
      {layout !== "phone" && (
        <label className="step-select if-wide" title="Rotation step while placing">
          <RotateCw size={15} />
          <select value={spinStep} onChange={(e) => store.setSpinStep(Number(e.target.value))} aria-label="Rotation step">
            {[90, 45, 15].map((d) => (
              <option key={d} value={d}>
                {d}°
              </option>
            ))}
          </select>
        </label>
      )}
      <button className="icon-btn" title="Zoom to fit (F)" aria-label="Zoom to fit" onClick={actions.frameAll}>
        <ScanEye size={18} />
      </button>
      {layout === "desktop" && (
        <>
          <button className="btn" title="Realistic picture of the model (path traced)" aria-label="Render" onClick={openRender}>
            <Aperture size={18} /> <span className="btn-text">Render</span>
          </button>
          <button className="btn" title="Building instructions and PDF" aria-label="Instructions" onClick={() => (setPanel("none"), openInstr())}>
            <BookOpen size={18} /> <span className="btn-text">Instructions</span>
          </button>
          <button className="btn" title="Parts list, export and store cart (L)" aria-label="Parts list" onClick={openBom}>
            <ClipboardList size={18} /> <span className="btn-text">Parts list</span>
          </button>
        </>
      )}
      {layout === "tablet" && (
        <>
          <button className="icon-btn if-wide" title="Realistic picture of the model" aria-label="Render" onClick={openRender}>
            <Aperture size={18} />
          </button>
          <button className="icon-btn if-wide" title="Building instructions" aria-label="Instructions" onClick={() => (setPanel("none"), openInstr())}>
            <BookOpen size={18} />
          </button>
          <button className="icon-btn if-wide" title="Parts list, export and store cart" aria-label="Parts list" onClick={openBom}>
            <ClipboardList size={18} />
          </button>
        </>
      )}
      {layout === "tablet" && (
        <>
          <button className={`panel-btn ${panel === "parts" ? "active" : ""}`} onClick={() => setPanel(panel === "parts" ? "none" : "parts")}>
            <Package size={18} /> Parts
          </button>
          <button className={`panel-btn ${panel === "model" ? "active" : ""}`} onClick={() => setPanel(panel === "model" ? "none" : "model")}>
            <Layers size={18} /> Model
          </button>
          <button className={`panel-btn ${panel === "checks" ? "active" : ""}`} onClick={() => setPanel(panel === "checks" ? "none" : "checks")}>
            <ShieldCheck size={18} /> Checks <ChecksBadge checker={core.checker} />
          </button>
        </>
      )}
    </header>
  );
}

/** Desktop: edit commands in the top bar (touch layouts use the floating bar). */
function EditButtons({ core }: { core: Core }) {
  const { store, actions } = core;
  const count = useEditor(store, (s) => s.selection.size);
  const isolating = useEditor(store, (s) => !!s.isolate);
  const none = count === 0;
  return (
    <div className="toolgroup">
      <button className="icon-btn" title="Duplicate (Ctrl+D)" aria-label="Duplicate" disabled={none} onClick={() => actions.duplicate()}>
        <Copy size={18} />
      </button>
      <button className="icon-btn" title="Delete (Del)" aria-label="Delete" disabled={none} onClick={actions.deleteSelection}>
        <Trash2 size={18} />
      </button>
      <button className="icon-btn" title="Hide (H) · Show all (Shift+H)" aria-label="Hide" disabled={none} onClick={actions.hideSelection}>
        <EyeOff size={18} />
      </button>
      <button className={`icon-btn ${isolating ? "active" : ""}`} title="Isolate (I)" aria-label="Isolate" disabled={none && !isolating} onClick={actions.isolate}>
        <Focus size={18} />
      </button>
      <button className="icon-btn" title="Group (G)" aria-label="Group" disabled={count < 2} onClick={actions.group}>
        <Group size={18} />
      </button>
      <button className="icon-btn" title="Ungroup (Shift+G)" aria-label="Ungroup" disabled={none} onClick={actions.ungroup}>
        <Ungroup size={18} />
      </button>
      <button className="icon-btn" title="Make submodel (Ctrl+G)" aria-label="Make submodel" disabled={none} onClick={actions.makeSubmodel}>
        <Boxes size={18} />
      </button>
      <button className="icon-btn" title="Fasten (B): screws and nuts through lined-up holes — the selection's, or all" aria-label="Fasten" onClick={() => void actions.fasten()}>
        <Wrench size={18} />
      </button>
    </div>
  );
}

function StatusBar({ core }: { core: Core }) {
  const parts = useEditor(core.store, (s) => partCount(s.model, s.editing));
  const selected = useEditor(core.store, (s) => s.selection.size);
  const mode = useController(core.ctl, (s) => s.mode);
  const snap = useController(core.ctl, (s) => s.snap);
  const hint =
    mode === "placing" || mode === "moving"
      ? "R / ← → turn · F / ↑ ↓ tip over · Ctrl: snap may turn the part · Alt: no snapping · Esc cancel" + (mode === "placing" ? " · C next connector · Shift+click keeps placing" : "")
      : "Left drag: move part or box select · Right drag: orbit · Middle drag: pan · Wheel: zoom";
  return (
    <footer className="statusbar">
      <span>
        {parts} parts{selected ? ` · ${selected} selected` : ""}
      </span>
      {snap && <span className="snap-label">Attached: {snap}</span>}
      <span className="spacer" />
      <span className="muted">{hint}</span>
      <a href="about.html" target="_blank" rel="noopener">
        About
      </a>
    </footer>
  );
}

/** Touch layouts: which submodel is being edited, and the way back. */
function EditingChip({ core }: { core: Core }) {
  const editing = useEditor(core.store, (s) => (s.editing === MAIN ? null : getAssembly(s.model, s.editing).name));
  const mode = useController(core.ctl, (s) => s.mode);
  if (!editing || mode !== "idle") return null;
  return (
    <button className="btn crumb editing-chip" onClick={core.actions.backToMain} title="Back to the main model">
      <span className="crumb-name">Editing: {editing}</span> ✕
    </button>
  );
}

function BoxOverlay({ ctl }: { ctl: Controller }) {
  const box = useController(ctl, (s) => s.box);
  if (!box) return null;
  const r = (ctl as unknown as { view: Viewport }).view.canvas.getBoundingClientRect();
  const style = { left: Math.min(box.x0, box.x1) - r.left, top: Math.min(box.y0, box.y1) - r.top, width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) };
  return <div className="box-overlay" style={style} />;
}

/** Shown while placing or dragging: rotate, flip, next connector; touch adds Place / Cancel. */
function PlacementBar({ core, touch }: { core: Core; touch: boolean }) {
  const mode = useController(core.ctl, (s) => s.mode);
  const snap = useController(core.ctl, (s) => s.snap);
  const awaiting = useController(core.ctl, (s) => s.awaitingConfirm);
  if (mode !== "placing" && mode !== "moving") return null;
  const { ctl } = core;
  return (
    <div className="floating placement-bar" role="toolbar" aria-label="Placement">
      <span className="snap-label">{snap ? snap : "Free"}</span>
      <TapButton className="icon-btn" title="Rotate left (Shift+R)" aria-label="Rotate left" onTap={() => ctl.spin(-1)}>
        <RotateCcw size={20} />
      </TapButton>
      <TapButton className="icon-btn" title="Rotate right (R)" aria-label="Rotate right" onTap={() => ctl.spin(1)}>
        <RotateCw size={20} />
      </TapButton>
      <TapButton className="icon-btn" title="Tip over (F)" aria-label="Tip over" onTap={() => ctl.flip()}>
        <FlipVertical2 size={20} />
      </TapButton>
      <TapButton className="icon-btn" title="Next connector (C)" aria-label="Next connector" onTap={() => ctl.cycle()}>
        <Shuffle size={20} />
      </TapButton>
      {(touch || awaiting) && mode === "placing" && (
        <>
          <TapButton className="btn primary" onTap={() => ctl.commit()}>
            <Check size={20} /> Place
          </TapButton>
          <TapButton className="icon-btn" title="Cancel (Esc)" aria-label="Cancel" onTap={() => ctl.cancel()}>
            <X size={20} />
          </TapButton>
        </>
      )}
    </div>
  );
}

/** Touch layouts: what to do with the selection. */
function SelectionBar({ core, layout }: { core: Core; layout: Layout }) {
  const { store, actions } = core;
  const count = useEditor(store, (s) => s.selection.size);
  const mode = useController(core.ctl, (s) => s.mode);
  if (!count || mode !== "idle") return null;
  return (
    <div className={`floating selection-bar ${layout}`} role="toolbar" aria-label="Selection">
      <span className="muted">{count} selected</span>
      <TapButton className="icon-btn" aria-label="Rotate 90°" title="Rotate 90°" onTap={() => actions.rotateSelection("y", 90)}>
        <RotateCw size={20} />
      </TapButton>
      <TapButton className="icon-btn" aria-label="Tip over" title="Tip over 90°" onTap={() => actions.rotateSelection("x", 90)}>
        <Rotate3d size={20} />
      </TapButton>
      <TapButton className="icon-btn" aria-label="Duplicate" title="Duplicate" onTap={() => actions.duplicate(true)}>
        <Copy size={20} />
      </TapButton>
      <TapButton className="icon-btn" aria-label="Hide" title="Hide" onTap={actions.hideSelection}>
        <EyeOff size={20} />
      </TapButton>
      <TapButton className="icon-btn" aria-label="Group" title="Group" disabled={count < 2} onTap={actions.group}>
        <Group size={20} />
      </TapButton>
      <TapButton className="icon-btn" aria-label="Make submodel" title="Make submodel" onTap={actions.makeSubmodel}>
        <Boxes size={20} />
      </TapButton>
      <TapButton className="icon-btn danger" aria-label="Delete" title="Delete" onTap={actions.deleteSelection}>
        <Trash2 size={20} />
      </TapButton>
    </div>
  );
}

function PhoneBar({ core, panel, setPanel }: { core: Core; panel: string; setPanel: (p: Panel) => void }) {
  const { store } = core;
  const tool = useEditor(store, (s) => s.tool);
  const boxMode = useEditor(store, (s) => s.boxMode);
  const nextTool: Record<Tool, Tool> = { select: "move", move: "rotate", rotate: "select" };
  const toolIcon = TOOLS.find((t) => t.tool === tool)!;
  return (
    <nav className="phonebar" aria-label="Tools">
      <TapButton className={panel === "parts" ? "active" : ""} onTap={() => setPanel(panel === "parts" ? "none" : "parts")}>
        <Package size={22} />
        <span>Parts</span>
      </TapButton>
      <TapButton className={boxMode ? "active" : ""} aria-pressed={boxMode} onTap={() => store.setBoxMode(!boxMode)}>
        <BoxSelect size={22} />
        <span>Box</span>
      </TapButton>
      <TapButton className={tool !== "select" ? "active" : ""} onTap={() => store.setTool(nextTool[tool])} aria-label={`Tool: ${toolIcon.label}`}>
        {toolIcon.icon}
        <span>{toolIcon.label}</span>
      </TapButton>
      <TapButton className={panel === "model" ? "active" : ""} onTap={() => setPanel(panel === "model" ? "none" : "model")}>
        <Layers size={22} />
        <span>Model</span>
      </TapButton>
      <TapButton className={panel === "checks" ? "active" : ""} onTap={() => setPanel(panel === "checks" ? "none" : "checks")}>
        <ShieldCheck size={22} />
        <span>
          Checks <ChecksBadge checker={core.checker} />
        </span>
      </TapButton>
    </nav>
  );
}

function FileMenu({ core, close, openBom, openInstr, openRender }: { core: Core; close: () => void; openBom: () => void; openInstr: () => void; openRender: () => void }) {
  const { actions, store } = core;
  const spinStep = useEditor(store, (s) => s.spinStep);
  const isolating = useEditor(store, (s) => !!s.isolate);
  const run = (fn: () => unknown) => () => {
    close();
    void fn();
  };
  return (
    <div className="sheet-backdrop" onClick={close}>
      <div className="sheet menu" onClick={(e) => e.stopPropagation()} role="menu">
        <button onClick={run(actions.newModel)}>
          <FilePlus size={20} /> New model
        </button>
        <button onClick={run(actions.open)}>
          <FolderOpen size={20} /> Open…
        </button>
        <button onClick={run(() => actions.importStudio())}>
          <FileInput size={20} /> Import Studio model (.io)…
        </button>
        <button onClick={run(() => actions.save())}>
          <Save size={20} /> Save
        </button>
        <button onClick={run(openBom)}>
          <ClipboardList size={20} /> Parts list
        </button>
        <button onClick={openInstr}>
          <BookOpen size={20} /> Instructions
        </button>
        <button onClick={run(openRender)}>
          <Aperture size={20} /> Render
        </button>
        <button onClick={run(actions.showAll)}>
          <EyeOff size={20} /> Show all{isolating ? " (end isolate)" : ""}
        </button>
        <label className="menu-row">
          <RotateCw size={20} /> Rotation step
          <select value={spinStep} onChange={(e) => store.setSpinStep(Number(e.target.value))}>
            {[90, 45, 15].map((d) => (
              <option key={d} value={d}>
                {d}°
              </option>
            ))}
          </select>
        </label>
        <a href="about.html" target="_blank" rel="noopener" onClick={close}>
          <Info size={20} /> About StudioCraft
        </a>
      </div>
    </div>
  );
}

function useKeyboard(core: Core | null, openBom: () => void) {
  useEffect(() => {
    if (!core) return;
    const { store, ctl, actions } = core;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      const busy = ctl.get().mode === "placing" || ctl.get().mode === "moving";
      const handled = (() => {
        if (busy) {
          if (k === "escape") ctl.cancel();
          else if (k === "r" || k === "arrowright") ctl.spin(e.shiftKey ? -1 : 1);
          else if (k === "arrowleft") ctl.spin(-1);
          else if (k === "arrowup") ctl.flip(1);
          else if (k === "arrowdown") ctl.flip(-1);
          else if (k === "f") ctl.flip();
          else if (k === "c" || k === "tab") ctl.cycle();
          else if (k === "enter") ctl.commit();
          else return false;
          return true;
        }
        if (mod && k === "z") e.shiftKey ? actions.redo() : actions.undo();
        else if (mod && k === "y") actions.redo();
        else if (mod && k === "s") void actions.save(e.shiftKey);
        else if (mod && k === "o") void actions.open();
        else if (mod && k === "n") actions.newModel();
        else if (mod && k === "a") actions.selectAll();
        else if (mod && k === "c") actions.copy();
        else if (mod && k === "v") actions.paste();
        else if (mod && k === "d") actions.duplicate();
        else if (mod && k === "g") actions.makeSubmodel();
        else if (mod) return false;
        else if (k === "delete" || k === "backspace") actions.deleteSelection();
        else if (k === "escape") store.clearSelection();
        else if (k === "h") e.shiftKey ? actions.showAll() : actions.hideSelection();
        else if (k === "i") actions.isolate();
        else if (k === "g") e.shiftKey ? actions.ungroup() : actions.group();
        else if (k === "b") void actions.fasten();
        else if (k === "l") openBom();
        else if (k === "f") actions.frameSelection();
        else if (k === "q") store.setTool("select");
        else if (k === "w") store.setTool("move");
        else if (k === "e") store.setTool("rotate");
        else if (k === "r" && store.get().selection.size) actions.rotateSelection("y", e.shiftKey ? -store.get().spinStep : store.get().spinStep);
        else return false;
        return true;
      })();
      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [core, openBom]);
}


/** What the render shows: the edited assembly as on screen (hidden and isolated parts respected). */
function renderItems(core: Core) {
  const s = core.store.get();
  return flatten(s.model, s.editing).map((p) => ({ part: p.part, matrix: p.matrix, hidden: p.hidden || (!!s.isolate && !s.isolate.has(p.top)) }));
}
