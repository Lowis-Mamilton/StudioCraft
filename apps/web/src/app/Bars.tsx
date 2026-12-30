// The builder's bars (ADR 0014): the MATRIX-blue top bar, and toolbars shaped
// like flat beams: buttons are holes at a fixed pitch, the active one is pinned.

import {
  Aperture,
  BookOpen,
  Box,
  BoxSelect,
  Boxes,
  Check,
  ClipboardList,
  Copy,
  Eye,
  EyeOff,
  FileInput,
  FilePlus,
  FlipVertical2,
  Focus,
  FolderOpen,
  Group,
  Info,
  Keyboard,
  Layers,
  Menu,
  MonitorDown,
  MousePointer2,
  Move3d,
  Package,
  PackageOpen,
  Redo2,
  Rotate3d,
  RotateCcw,
  RotateCw,
  Save,
  SaveAll,
  ScanEye,
  ShieldCheck,
  Shuffle,
  Trash2,
  Undo2,
  Ungroup,
  Wrench,
  X,
} from "lucide-react";
import { useEffect } from "react";
import { getAssembly, MAIN, partCount } from "../editor/model";
import { type Tool, useEditor } from "../editor/store";
import type { Viewport } from "../viewport/Viewport";
import type { Controller } from "../viewport/controller";
import type { ViewName } from "./actions";
import type { Checker } from "./checks";
import { useChecks } from "./ChecksPanel";
import { type Core, type Openers, type Panel, useController } from "./core";
import type { Layout } from "./layout";
import { TapButton } from "./TapButton";

const TOOLS: { tool: Tool; label: string; icon: React.ReactNode; key: string }[] = [
  { tool: "select", label: "Select", icon: <MousePointer2 size={18} />, key: "Q" },
  { tool: "move", label: "Move", icon: <Move3d size={18} />, key: "W" },
  { tool: "rotate", label: "Rotate", icon: <Rotate3d size={18} />, key: "E" },
];

export function ChecksBadge({ checker }: { checker: Checker }) {
  const s = useChecks(checker);
  if (!s.issues.length) return null;
  const serious = s.issues.some((i) => i.kind === "collision" || i.kind === "floating");
  return <span className={`badge ${serious ? "bad" : ""}`}>{s.issues.length}</span>;
}

/** The MATRIX logo: the full lockup where there is room, otherwise the arm. */
export function Logo() {
  return (
    <span className="brand">
      <img className="brand-logo" src="brand/matrix-logo-white.png" alt="MATRIX Robotics System" width={108} height={34} draggable={false} />
      <img className="brand-mark" src="brand/matrix-mark-white.png" alt="MATRIX" width={37} height={32} draggable={false} />
      <span className="brand-name">StudioCraft</span>
    </span>
  );
}

export function TopBar({ core, layout, panel, setPanel, open }: { core: Core; layout: Layout; panel: Panel; setPanel: (p: Panel) => void; open: Openers }) {
  const { store, actions } = core;
  const canUndo = useEditor(store, (s) => s.canUndo);
  const canRedo = useEditor(store, (s) => s.canRedo);
  const name = useEditor(store, (s) => s.model.name);
  const dirty = useEditor(store, (s) => s.dirty);
  const toggle = (p: Panel) => () => setPanel(panel === p ? "none" : p);
  return (
    <header className="topbar">
      <button className="icon-btn" aria-label="Menu" title="Menu" aria-expanded={panel === "menu"} onClick={toggle("menu")}>
        <Menu size={22} />
      </button>
      <Logo />
      <input className="model-name" value={name} aria-label="Model name" onChange={(e) => store.rename(e.target.value)} title={dirty ? "Changes not saved to a file yet" : "Model name"} />
      {dirty && <span className="dirty-dot" title="Changes not saved to a file yet" />}
      {layout !== "phone" && (
        <button className="icon-btn if-wide" title="Save (Ctrl+S)" aria-label="Save" onClick={() => void actions.save()}>
          <Save size={18} />
        </button>
      )}
      <button className="icon-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!canUndo} onClick={actions.undo}>
        <Undo2 size={18} />
      </button>
      <button className="icon-btn" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={!canRedo} onClick={actions.redo}>
        <Redo2 size={18} />
      </button>
      <div className="spacer" />
      {layout === "phone" ? (
        <button className="icon-btn" title="Zoom to fit" aria-label="Zoom to fit" onClick={actions.frameAll}>
          <ScanEye size={20} />
        </button>
      ) : (
        <div className="outputs if-wide">
          <button className="out-btn" title="Building steps and a PDF booklet" aria-label="Instructions" onClick={open.instructions}>
            <BookOpen size={18} /> <span className="btn-text">Instructions</span>
          </button>
          <button className="out-btn" title="A realistic picture of the model" aria-label="Render" onClick={open.render}>
            <Aperture size={18} /> <span className="btn-text">Render</span>
          </button>
          <button className="out-btn" title="What to buy: Excel, PDF and the store cart (L)" aria-label="Parts list" onClick={open.bom}>
            <ClipboardList size={18} /> <span className="btn-text">Parts list</span>
          </button>
        </div>
      )}
      {layout === "tablet" && (
        <div className="panel-btns">
          <button className={`panel-btn ${panel === "parts" ? "active" : ""}`} onClick={toggle("parts")}>
            <Package size={18} /> Parts
          </button>
          <button className={`panel-btn ${panel === "model" ? "active" : ""}`} onClick={toggle("model")}>
            <Layers size={18} /> Model
          </button>
          <button className={`panel-btn ${panel === "checks" ? "active" : ""}`} onClick={toggle("checks")}>
            <ShieldCheck size={18} /> Checks <ChecksBadge checker={core.checker} />
          </button>
        </div>
      )}
    </header>
  );
}

/** Left of the view: what the pointer does, and one-click fastening. */
export function ToolBeam({ core }: { core: Core }) {
  const { store, actions } = core;
  const tool = useEditor(store, (s) => s.tool);
  const boxMode = useEditor(store, (s) => s.boxMode);
  const { unfastened } = useChecks(core.checker);
  return (
    <div className="beam tool-beam" role="toolbar" aria-label="Tools" aria-orientation="vertical">
      {TOOLS.map((t) => (
        <button key={t.tool} className={`hole ${tool === t.tool && !boxMode ? "active" : ""}`} title={`${t.label} (${t.key})`} aria-label={t.label} aria-pressed={tool === t.tool && !boxMode} onClick={() => (store.setBoxMode(false), store.setTool(t.tool))}>
          {t.icon}
        </button>
      ))}
      <button className={`hole ${boxMode ? "active" : ""}`} title="Box select: drag across the view" aria-label="Box select" aria-pressed={boxMode} onClick={() => store.setBoxMode(!boxMode)}>
        <BoxSelect size={18} />
      </button>
      <button
        className={`hole fasten ${unfastened ? "go" : ""}`}
        title="Fasten (B): put screws and nuts through lined-up holes, the selection's or all"
        aria-label="Fasten"
        onClick={() => void actions.fasten()}
      >
        <Wrench size={18} />
        {unfastened > 0 && <span className="badge">{unfastened}</span>}
      </button>
    </div>
  );
}

/** A cube with the face the view looks at filled in. */
function CubeIcon({ face }: { face: "front" | "right" | "top" | null }) {
  const at = { top: "M12 3 20 7.5 12 12 4 7.5Z", front: "M4 7.5 12 12v9L4 16.5Z", right: "M20 7.5 12 12v9l8-4.5Z" };
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden>
      {face && <path d={at[face]} fill="currentColor" />}
      <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9Z M4 7.5 12 12l8-4.5 M12 12v9" />
    </svg>
  );
}

const VIEWS: { name: ViewName; label: string; key: string }[] = [
  { name: "angled", label: "Angled view", key: "1" },
  { name: "front", label: "Front view", key: "2" },
  { name: "right", label: "Right view", key: "3" },
  { name: "top", label: "Top view", key: "4" },
];

/** Right of the view: where to look from. */
export function ViewBeam({ core }: { core: Core }) {
  return (
    <div className="beam view-beam" role="toolbar" aria-label="View" aria-orientation="vertical">
      <button className="hole" title="Zoom to fit (F)" aria-label="Zoom to fit" onClick={core.actions.frameAll}>
        <ScanEye size={18} />
      </button>
      {VIEWS.map((v) => (
        <button key={v.name} className="hole" title={`${v.label} (${v.key})`} aria-label={v.label} onClick={() => core.actions.lookFrom(v.name)}>
          <CubeIcon face={v.name === "angled" ? null : v.name} />
        </button>
      ))}
    </div>
  );
}

/** Shown while placing or dragging: turn, tip over, next connector; touch adds Place / Cancel. */
export function PlacementBar({ core, touch }: { core: Core; touch: boolean }) {
  const mode = useController(core.ctl, (s) => s.mode);
  const snap = useController(core.ctl, (s) => s.snap);
  const awaiting = useController(core.ctl, (s) => s.awaitingConfirm);
  const step = useEditor(core.store, (s) => s.spinStep);
  if (mode !== "placing" && mode !== "moving") return null;
  const { ctl, store } = core;
  return (
    <div className="floating beam placement-bar" role="toolbar" aria-label="Placement">
      <span className={`snap-label ${snap ? "on" : ""}`}>{snap ? snap : "Not attached"}</span>
      <TapButton className="hole" title="Rotate left (Shift+R)" aria-label="Rotate left" onTap={() => ctl.spin(-1)}>
        <RotateCcw size={20} />
      </TapButton>
      <TapButton className="hole step-btn" title="How far one turn goes" aria-label={`Rotation step ${step}°`} onTap={() => store.setSpinStep(step === 90 ? 45 : step === 45 ? 15 : 90)}>
        {step}°
      </TapButton>
      <TapButton className="hole" title="Rotate right (R)" aria-label="Rotate right" onTap={() => ctl.spin(1)}>
        <RotateCw size={20} />
      </TapButton>
      <TapButton className="hole" title="Tip over (F)" aria-label="Tip over" onTap={() => ctl.flip()}>
        <FlipVertical2 size={20} />
      </TapButton>
      <TapButton className="hole" title="Next connector (C)" aria-label="Next connector" onTap={() => ctl.cycle()}>
        <Shuffle size={20} />
      </TapButton>
      {(touch || awaiting) && mode === "placing" && (
        <>
          <TapButton className="btn go" onTap={() => ctl.commit()}>
            <Check size={20} /> Place
          </TapButton>
          <TapButton className="hole" title="Cancel (Esc)" aria-label="Cancel" onTap={() => ctl.cancel()}>
            <X size={20} />
          </TapButton>
        </>
      )}
    </div>
  );
}

/** What to do with the selection. */
export function SelectionBar({ core, layout }: { core: Core; layout: Layout }) {
  const { store, actions } = core;
  const selection = useEditor(store, (s) => s.selection);
  const items = useEditor(store, (s) => getAssembly(s.model, s.editing).items);
  const isolating = useEditor(store, (s) => !!s.isolate);
  const mode = useController(core.ctl, (s) => s.mode);
  const count = selection.size;
  if (!count || mode !== "idle") return null;
  const chosen = items.filter((i) => selection.has(i.id));
  const grouped = chosen.some((i) => i.group);
  const submodels = chosen.length > 0 && chosen.every((i) => i.type === "submodel");
  return (
    <div className={`floating beam selection-bar ${layout}`} role="toolbar" aria-label="Selection">
      <span className="count">{count} selected</span>
      <TapButton className="hole" aria-label="Rotate 90°" title="Turn 90°" onTap={() => actions.rotateSelection("y", 90)}>
        <RotateCw size={18} />
      </TapButton>
      <TapButton className="hole" aria-label="Tip over" title="Tip over 90°" onTap={() => actions.rotateSelection("x", 90)}>
        <FlipVertical2 size={18} />
      </TapButton>
      <TapButton className="hole" aria-label="Duplicate" title="Duplicate (Ctrl+D)" onTap={() => actions.duplicate(layout !== "desktop")}>
        <Copy size={18} />
      </TapButton>
      <TapButton className="hole" aria-label="Hide" title="Hide (H)" onTap={actions.hideSelection}>
        <EyeOff size={18} />
      </TapButton>
      <TapButton className={`hole ${isolating ? "active" : ""}`} aria-label="Isolate" aria-pressed={isolating} title="Show only this (I)" onTap={actions.isolate}>
        <Focus size={18} />
      </TapButton>
      {grouped ? (
        <TapButton className="hole" aria-label="Ungroup" title="Ungroup (Shift+G)" onTap={actions.ungroup}>
          <Ungroup size={18} />
        </TapButton>
      ) : (
        <TapButton className="hole" aria-label="Group" title="Group (G)" disabled={count < 2} onTap={actions.group}>
          <Group size={18} />
        </TapButton>
      )}
      {submodels ? (
        <TapButton className="hole" aria-label="Take apart" title="Take apart: turn the submodel back into parts" onTap={actions.explode}>
          <PackageOpen size={18} />
        </TapButton>
      ) : (
        <TapButton className="hole" aria-label="Make submodel" title="Make submodel (Ctrl+G)" onTap={actions.makeSubmodel}>
          <Boxes size={18} />
        </TapButton>
      )}
      <TapButton className="hole danger" aria-label="Delete" title="Delete (Del)" onTap={actions.deleteSelection}>
        <Trash2 size={18} />
      </TapButton>
    </div>
  );
}

/** What the view leaves out or is limited to, and the way back. */
export function ViewChips({ core }: { core: Core }) {
  const editing = useEditor(core.store, (s) => (s.editing === MAIN ? null : getAssembly(s.model, s.editing).name));
  const isolated = useEditor(core.store, (s) => s.isolate?.size ?? 0);
  const hidden = useEditor(core.store, (s) => getAssembly(s.model, s.editing).items.reduce((n, i) => n + (i.hidden ? 1 : 0), 0));
  const mode = useController(core.ctl, (s) => s.mode);
  if (mode !== "idle" || (!editing && !isolated && !hidden)) return null;
  return (
    <div className="chips">
      {editing && (
        <button className="chip crumb" onClick={core.actions.backToMain} title="Back to the main model">
          <span className="crumb-name">Editing {editing}</span> <X size={15} aria-hidden />
        </button>
      )}
      {(isolated > 0 || hidden > 0) && (
        <button className="chip" onClick={core.actions.showAll}>
          <Eye size={15} aria-hidden /> {isolated ? "Show everything" : `Show ${hidden} hidden`}
        </button>
      )}
    </div>
  );
}

/** An empty model: how to begin. */
export function EmptyState({ core, layout, browse }: { core: Core; layout: Layout; browse: () => void }) {
  const empty = useEditor(core.store, (s) => s.editing === MAIN && !s.model.main.items.length);
  const mode = useController(core.ctl, (s) => s.mode);
  if (!empty || mode !== "idle") return null;
  return (
    <div className="empty">
      <h2>Start with a beam</h2>
      <p>{layout === "desktop" ? "Pick a part on the left, then click where it goes. Holes and shafts snap together." : "Pick a part, drag it into place, then tap Place. Holes and shafts snap together."}</p>
      <div className="empty-buttons">
        {layout === "phone" && (
          <button className="btn primary" onClick={browse}>
            <Package size={18} /> Browse parts
          </button>
        )}
        <button className="btn" onClick={() => void core.actions.openExample()}>
          <Box size={18} /> Open the example rover
        </button>
      </div>
    </div>
  );
}

export function BoxOverlay({ ctl }: { ctl: Controller }) {
  const box = useController(ctl, (s) => s.box);
  if (!box) return null;
  const r = (ctl as unknown as { view: Viewport }).view.canvas.getBoundingClientRect();
  const style = { left: Math.min(box.x0, box.x1) - r.left, top: Math.min(box.y0, box.y1) - r.top, width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) };
  return <div className="box-overlay" style={style} />;
}

export function StatusBar({ core, openShortcuts }: { core: Core; openShortcuts: () => void }) {
  const parts = useEditor(core.store, (s) => partCount(s.model, s.editing));
  const mode = useController(core.ctl, (s) => s.mode);
  const busy = mode === "placing" || mode === "moving";
  const hints: [string, string][] = busy
    ? [
        ["R", "turn"],
        ["F", "tip over"],
        ["C", "next connector"],
        ["Alt", "no snapping"],
        ["Esc", "cancel"],
      ]
    : [
        ["Drag", "move or box select"],
        ["Right drag", "orbit"],
        ["Middle drag", "pan"],
        ["Wheel", "zoom"],
      ];
  return (
    <footer className="statusbar">
      <span className="status-count">{parts === 1 ? "1 part" : `${parts} parts`}</span>
      <span className="spacer" />
      {hints.map(([key, what]) => (
        <span key={key} className="hint">
          <kbd>{key}</kbd> {what}
        </span>
      ))}
      <button className="link-btn" onClick={openShortcuts}>
        All shortcuts
      </button>
    </footer>
  );
}

export function PhoneBar({ core, panel, setPanel }: { core: Core; panel: Panel; setPanel: (p: Panel) => void }) {
  const { store } = core;
  const tool = useEditor(store, (s) => s.tool);
  const boxMode = useEditor(store, (s) => s.boxMode);
  const nextTool: Record<Tool, Tool> = { select: "move", move: "rotate", rotate: "select" };
  const toolIcon = TOOLS.find((t) => t.tool === tool)!;
  const toggle = (p: Panel) => () => setPanel(panel === p ? "none" : p);
  return (
    <nav className="phonebar" aria-label="Tools">
      <TapButton className={panel === "parts" ? "active" : ""} onTap={toggle("parts")}>
        <i>
          <Package size={20} />
        </i>
        <span>Parts</span>
      </TapButton>
      <TapButton className={boxMode ? "active" : ""} aria-pressed={boxMode} onTap={() => store.setBoxMode(!boxMode)}>
        <i>
          <BoxSelect size={20} />
        </i>
        <span>Box</span>
      </TapButton>
      <TapButton className={tool !== "select" ? "active" : ""} onTap={() => store.setTool(nextTool[tool])} aria-label={`Tool: ${toolIcon.label}`}>
        <i>{toolIcon.icon}</i>
        <span>{toolIcon.label}</span>
      </TapButton>
      <TapButton className={panel === "model" ? "active" : ""} onTap={toggle("model")}>
        <i>
          <Layers size={20} />
        </i>
        <span>Model</span>
      </TapButton>
      <TapButton className={panel === "checks" ? "active" : ""} onTap={toggle("checks")}>
        <i>
          <ShieldCheck size={20} />
          <ChecksBadge checker={core.checker} />
        </i>
        <span>Checks</span>
      </TapButton>
    </nav>
  );
}

export function MainMenu({ core, layout, close, open }: { core: Core; layout: Layout; close: () => void; open: Openers }) {
  const { actions, store } = core;
  const spinStep = useEditor(store, (s) => s.spinStep);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [close]);
  const desktop = layout === "desktop";
  const item = (label: string, icon: React.ReactNode, fn: () => unknown, key?: string) => (
    <button
      onClick={() => {
        close();
        void fn();
      }}
    >
      {icon} <span>{label}</span> {desktop && key && <kbd>{key}</kbd>}
    </button>
  );
  return (
    <div className="sheet-backdrop" onClick={close}>
      <div className="sheet menu" onClick={(e) => e.stopPropagation()} role="menu">
        {item("New model", <FilePlus size={19} />, actions.newModel)}
        {item("Open…", <FolderOpen size={19} />, actions.open, "Ctrl+O")}
        {item("Import Studio model (.io)…", <FileInput size={19} />, () => actions.importStudio())}
        {item("Save", <Save size={19} />, () => actions.save(), "Ctrl+S")}
        {item("Save as…", <SaveAll size={19} />, () => actions.save(true), "Ctrl+Shift+S")}
        {item("Example rover", <Box size={19} />, actions.openExample)}
        <hr />
        {item("Instructions", <BookOpen size={19} />, open.instructions)}
        {item("Render", <Aperture size={19} />, open.render)}
        {item("Parts list", <ClipboardList size={19} />, open.bom, "L")}
        <hr />
        <label className="menu-row">
          <RotateCw size={19} /> Rotation step
          <select value={spinStep} onChange={(e) => store.setSpinStep(Number(e.target.value))}>
            {[90, 45, 15].map((d) => (
              <option key={d} value={d}>
                {d}°
              </option>
            ))}
          </select>
        </label>
        {desktop && item("Mouse and keyboard", <Keyboard size={19} />, open.shortcuts, "?")}
        {item("Install and offline use", <MonitorDown size={19} />, open.offline)}
        <a href="about.html" target="_blank" rel="noopener" onClick={close}>
          <Info size={19} /> <span>About StudioCraft</span>
        </a>
      </div>
    </div>
  );
}
