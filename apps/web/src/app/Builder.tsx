// The builder: one editor core and 3D view, arranged for desktop, tablet or
// phone (ADR 0007).

import { Layers, ShieldCheck, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { kitUsage, useOwnCounts } from "../library/kits";
import { AskDialog } from "./ask";
import { BoxOverlay, ChecksBadge, EmptyState, MainMenu, PhoneBar, PlacementBar, SelectionBar, StatusBar, ToolBeam, TopBar, ViewBeam, ViewChips } from "./Bars";
import { BomDialog } from "./BomDialog";
import { type Core, type Openers, type Panel } from "./core";
import { Inspector } from "./Inspector";
import { InstructionsBar, InstructionsPanel } from "./InstructionsPanel";
import { OfflineDialog, partFilesFor } from "./OfflineDialog";
import { Shortcuts } from "./Shortcuts";
import { applyUpdate, onLaunchedFile, topUp, usePwa } from "../pwa/pwa";

// The path tracer is big; it loads when Render is first opened (ADR 0009).
const RenderDialog = lazy(() => import("../render/RenderDialog"));
import type { Library, LibraryPart } from "../library/library";
import { ensureConnectors } from "../library/library";
import { flatten, MAIN } from "../editor/model";
import { readAutosave, writeAutosave } from "../editor/persist";
import { EditorStore } from "../editor/store";
import { Controller } from "../viewport/controller";
import { Viewport } from "../viewport/Viewport";
import { Actions, type ViewName } from "./actions";
import { Checker } from "./checks";
import { ChecksPanel } from "./ChecksPanel";
import { buildBench, measureFps } from "./bench";
import { currentLayout, isTouchLayout, type Layout, useLandscape, useLayout } from "./layout";
import { ModelTree } from "./ModelTree";
import { Palette } from "./Palette";
import { useCoreVersion } from "../useCoreVersion";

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
      void ensureConnectors(flatten(m, MAIN).map((p) => p.part)).then(() => view.requestRender(), (e) => console.warn(e));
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
        // After the last session, which may hold changes to ask about.
        onLaunchedFile((handle) => void actions.openLaunched(handle));
        void topUp(partFilesFor(library, view.meshFile));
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

  const [bomOpen, setBomOpen] = useState(false);
  const [instrOpen, setInstrOpen] = useState(false);
  const [renderOpen, setRenderOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [offlineOpen, setOfflineOpen] = useState(false);
  const update = usePwa().update;
  const [updateLater, setUpdateLater] = useState(false);
  const open: Openers = useMemo(
    () => ({
      bom: () => setBomOpen(true),
      instructions: () => (setPanel("none"), setInstrOpen(true)),
      render: () => setRenderOpen(true),
      shortcuts: () => setShortcutsOpen(true),
      offline: () => setOfflineOpen(true),
    }),
    [],
  );
  useKeyboard(instrOpen || renderOpen || bomOpen || shortcutsOpen || offlineOpen ? null : core, open);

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
  const model = useEditorMaybe(core, (s) => s.model);
  const kitId = model?.kit ?? null;
  const ownCounts = useOwnCounts();
  const usage = useMemo(() => {
    const kit = kitId ? library.kits.find((k) => k.id === kitId) : undefined;
    return kit && model ? kitUsage(kit, flatten(model, MAIN).map((p) => p.part)) : null;
  }, [kitId, model, library, ownCounts]);
  useEffect(() => {
    if (core) core.view.sideInset = layout === "phone" || instrOpen ? 0 : 64;
  }, [core, layout, instrOpen]);
  // The checks compare with the box's quantities too.
  useEffect(() => {
    if (core && core.store.get().model.kit) void core.checker.run();
  }, [core, ownCounts]);

  const pick = (part: LibraryPart, e: React.PointerEvent) => {
    if (!core) return;
    if (touch) {
      if (layout === "phone") setPanel("none");
      void core.actions.placePart(part.id, { touch: true });
      return;
    }
    // Desktop: the part follows the pointer; releasing over the view after a drag drops it.
    const start = { x: e.clientX, y: e.clientY };
    void core.actions.placePart(part.id, { keepPlacing: e.shiftKey });
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointerup", up);
      const moved = Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 6;
      if (moved && ev.target === core.view.canvas) core.ctl.dropAt(ev.clientX, ev.clientY);
    };
    window.addEventListener("pointerup", up);
  };

  const notifyToast = (text: string, kind: "info" | "error" = "info") => setToast({ text, kind, id: Date.now() });
  const closeInstr = () => {
    setInstrOpen(false);
    setPanel(homePanel(layout));
  };
  const instrPanel = core && instrOpen && (
    <InstructionsPanel store={core.store} view={core.view} ctl={core.ctl} actions={core.actions} instr={core.instr} library={library} onClose={closeInstr} notify={notifyToast} />
  );

  return (
    <div className={`app layout-${layout} ${instrOpen ? `instr-mode ${instrBeside ? "instr-beside" : "instr-below"}` : ""}`}>
      {core && (instrOpen ? <InstructionsBar store={core.store} actions={core.actions} onClose={closeInstr} /> : <TopBar core={core} layout={layout} panel={panel} setPanel={setPanel} open={open} />)}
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
          {core && !instrOpen && (
            <>
              {layout !== "phone" && <ToolBeam core={core} />}
              {layout !== "phone" && <ViewBeam core={core} />}
              <ViewChips core={core} />
              {(layout !== "phone" || panel === "none" || panel === "menu") && <EmptyState core={core} layout={layout} browse={() => setPanel("parts")} />}
              <PlacementBar core={core} touch={touch} />
              <SelectionBar core={core} layout={layout} />
            </>
          )}
        </div>
        {core && !instrOpen && (layout === "desktop" || panel === "model" || panel === "checks") && (
          <aside className={`side side-right ${layout !== "desktop" ? "drawer" : ""}`}>
            {layout !== "desktop" && <DrawerHeader title={panel === "checks" ? "Checks" : "Model"} onClose={() => setPanel("none")} />}
            {layout === "desktop" && <RightTabs core={core} tab={rightTab} setTab={setRightTab} />}
            {(layout === "desktop" ? rightTab === "checks" : panel === "checks") ? (
              <ChecksPanel checker={core.checker} actions={core.actions} />
            ) : (
              <>
                <ModelTree store={core.store} actions={core.actions} library={library} touch={touch} />
                <Inspector core={core} library={library} />
              </>
            )}
          </aside>
        )}
      </div>
      {core && layout === "desktop" && !instrOpen && <StatusBar core={core} openShortcuts={open.shortcuts} />}
      {core && layout === "phone" && !instrOpen && <PhoneBar core={core} panel={panel} setPanel={setPanel} />}
      {core && panel === "menu" && <MainMenu core={core} layout={layout} close={() => setPanel(homePanel(layout))} open={open} />}
      {core && renderOpen && (
        <Suspense fallback={null}>
          <RenderDialog items={renderItems(core)} library={library} camera={core.view.camera} onClose={() => setRenderOpen(false)} fileName={core.store.get().model.name || "StudioCraft render"} />
        </Suspense>
      )}
      {core && bomOpen && <BomDialog store={core.store} library={library} onClose={() => setBomOpen(false)} notify={notifyToast} />}
      {shortcutsOpen && <Shortcuts onClose={() => setShortcutsOpen(false)} />}
      {core && offlineOpen && <OfflineDialog library={library} meshFile={core.view.meshFile} onClose={() => setOfflineOpen(false)} />}
      <AskDialog />
      {update && !updateLater && (
        <div className="update" role="status">
          <span>A new version of StudioCraft is ready.</span>
          <button className="btn primary" onClick={applyUpdate}>
            Reload
          </button>
          <button className="icon-btn" aria-label="Update later" title="Update later" onClick={() => setUpdateLater(true)}>
            <X size={18} />
          </button>
        </div>
      )}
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

const VIEW_KEYS: Record<string, ViewName> = { "1": "angled", "2": "front", "3": "right", "4": "top" };
/** Arrow keys move the selection as seen on screen: right, up (away or up the wall), lift. */
const NUDGE: Record<string, [right: number, away: number, up: number]> = {
  arrowright: [1, 0, 0],
  arrowleft: [-1, 0, 0],
  arrowup: [0, 1, 0],
  arrowdown: [0, -1, 0],
  pageup: [0, 0, 1],
  pagedown: [0, 0, -1],
};

function useKeyboard(core: Core | null, open: Openers) {
  useEffect(() => {
    if (!core) return;
    const { store, ctl, actions } = core;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable], .modal")) return;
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
        else if (k === "l") open.bom();
        else if (k === "?") open.shortcuts();
        else if (k in VIEW_KEYS) actions.lookFrom(VIEW_KEYS[k]!);
        else if (k in NUDGE && store.get().selection.size) actions.nudge(NUDGE[k]!, e.shiftKey ? 1 : 8);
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
  }, [core, open]);
}


/** What the render shows: the edited assembly as on screen (hidden and isolated parts respected). */
function renderItems(core: Core) {
  const s = core.store.get();
  return flatten(s.model, s.editing).map((p) => ({ part: p.part, matrix: p.matrix, hidden: p.hidden || (!!s.isolate && !s.isolate.has(p.top)) }));
}
