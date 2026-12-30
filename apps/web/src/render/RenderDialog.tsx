// Realistic render of the model (M7, ADR 0009): choose lighting, background,
// size and samples, watch the image converge, download a PNG. The path tracer
// is loaded on first open and runs in small slices per animation frame, so
// the page stays responsive.

import { Download, Play, Square, X } from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type * as THREE from "three";
import type { Library } from "../library/library";
import {
  BACKGROUNDS,
  type BackgroundId,
  backgroundCss,
  PRESETS,
  type PresetId,
  type RenderSettings,
  SAMPLE_COUNTS,
  SIZES,
  sizeOf,
} from "./options";
import type { RenderItem } from "./scene";
import type { LoadStage, RenderSession } from "./session";
import { checkRenderSupport } from "./support";
import "./render.css";

export interface RenderDialogProps {
  /** Part instances in world space, e.g. `flatten(model, assemblyId)`; hidden ones are left out. */
  items: readonly RenderItem[];
  library: Pick<Library, "parts">;
  /** The viewport camera: the render starts from this view (it is copied, not changed). */
  camera: THREE.PerspectiveCamera;
  onClose: () => void;
  /** Download file name without ".png". */
  fileName?: string;
}

interface Stats {
  samples: number;
  elapsed: number;
  compiling: boolean;
  done: boolean;
}

const coarse = () => typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;

export function RenderDialog({ items, library, camera, onClose, fileName = "studiocraft-render" }: RenderDialogProps) {
  const support = useMemo(checkRenderSupport, []);
  const maxSize = support.ok ? support.maxSize : 4096;
  const touch = useMemo(coarse, []);
  const visible = useMemo(() => items.filter((i) => !i.hidden), [items]);

  const [preset, setPreset] = useState<PresetId>("studio");
  const [background, setBackground] = useState<BackgroundId>("white");
  const [floor, setFloor] = useState(true);
  const [sizeId, setSizeId] = useState(touch ? "window" : "1080p");
  const [samples, setSamples] = useState(touch ? 64 : 256);
  const [denoise, setDenoise] = useState(true);
  const size = useMemo(() => sizeOf(sizeId, maxSize), [sizeId, maxSize]);
  const settings = useMemo<RenderSettings>(
    () => ({ preset, background, floor, width: size.width, height: size.height, samples, denoise }),
    [preset, background, floor, size, samples, denoise],
  );

  const [session, setSession] = useState<RenderSession | null>(null);
  const [load, setLoad] = useState<{ stage: LoadStage | "start"; progress: number }>({ stage: "start", progress: 0 });
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(true);
  const [stats, setStats] = useState<Stats>({ samples: 0, elapsed: 0, compiling: true, done: false });
  const runningRef = useRef(running);
  runningRef.current = running;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const frameRef = useRef<HTMLDivElement>(null);

  // Load the path tracer and build the scene once, from what was passed on open.
  useEffect(() => {
    if (!support.ok || !visible.length) return;
    const abort = new AbortController();
    let created: RenderSession | null = null;
    import("./session")
      .then(({ RenderSession }) =>
        RenderSession.create({
          items: visible,
          library,
          camera,
          settings: settingsRef.current,
          detail: touch ? "low" : "auto",
          signal: abort.signal,
          onProgress: (stage, progress) => setLoad({ stage, progress }),
        }),
      )
      .then((s) => {
        if (abort.signal.aborted) return s.dispose();
        created = s;
        s.onLost = () => setError("The graphics device ran out of memory or was reset. Close this window and try a smaller size.");
        setSession(s);
      })
      .catch((e: unknown) => {
        if (abort.signal.aborted) return;
        console.error(e);
        setError(`Could not prepare the render: ${e instanceof Error ? e.message : String(e)}`);
      });
    return () => {
      abort.abort();
      created?.dispose();
      setSession(null);
    };
    // Renders what was passed when the dialog opened.
  }, []);

  useEffect(() => {
    const frame = frameRef.current;
    if (session && frame) frame.appendChild(session.canvas).classList.add("render-canvas");
  }, [session]);

  useEffect(() => session?.update(settings), [session, settings]);

  // Render in slices, one per animation frame (the session paces itself).
  useEffect(() => {
    if (!session) return;
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    let elapsed = 0;
    let prevSamples = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = now - last;
      last = now;
      if (session.lost) return;
      if (session.samples < prevSamples) elapsed = 0;
      if (runningRef.current && !session.done && !session.compiling) {
        session.frame(dt);
        elapsed += Math.min(dt, 250);
      }
      prevSamples = session.samples;
      if (now - lastUi > 120 || session.done) {
        lastUi = now;
        const next = { samples: session.samples, elapsed, compiling: session.compiling, done: session.done };
        setStats((s) => (s.samples === next.samples && s.compiling === next.compiling && s.done === next.done ? s : next));
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [session]);

  // Modal: keys go to the dialog only (the builder's shortcuts listen on window).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  /** Any change to the picture renders again, even after Stop. */
  const change = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setRunning(true);
  };

  const download = async () => {
    if (!session) return;
    try {
      const url = URL.createObjectURL(await session.toBlob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const status = statusOf({ support, error, empty: !visible.length, session, load, stats, running, target: samples });
  const ready = !!session && !error;

  return createPortal(
    <div className="render-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="render-dialog" role="dialog" aria-modal="true" aria-labelledby="render-title" data-testid="render-dialog">
        <header className="render-head">
          <h2 id="render-title">Render</h2>
          <button className="icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close" autoFocus>
            <X size={18} />
          </button>
        </header>
        <div className="render-body">
          <div className="render-stage">
            <div className="render-frame" ref={frameRef} style={{ "--ar": `${size.width} / ${size.height}`, background: backgroundCss(preset, background) } as CSSProperties}>
              {!ready && <div className={`render-overlay${error || !support.ok ? " render-error" : ""}`}>{status.text}</div>}
            </div>
          </div>
          <aside className="render-side">
            <Segmented label="Lighting" value={preset} options={PRESETS} disabled={!support.ok} onChange={change((v: PresetId) => {
              setPreset(v);
              if (v === "dark" && background === "white") setBackground("gradient");
            })} />
            <Segmented label="Background" value={background} options={BACKGROUNDS} disabled={!support.ok} onChange={change((v: BackgroundId) => {
              setBackground(v);
              if (v === "transparent") setFloor(false);
            })} />
            <label className="render-check render-wide">
              <input type="checkbox" checked={floor} disabled={!support.ok} onChange={(e) => change(setFloor)(e.target.checked)} />
              Floor with shadows
            </label>
            <label className="render-field">
              <span>Size</span>
              <select value={sizeId} disabled={!support.ok} onChange={(e) => change(setSizeId)(e.target.value)}>
                {SIZES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id === "window" ? `${s.label} (${sizeOf("window", maxSize).width} × ${sizeOf("window", maxSize).height})` : s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="render-field">
              <span>Samples</span>
              <select value={samples} disabled={!support.ok} onChange={(e) => change(setSamples)(Number(e.target.value))}>
                {SAMPLE_COUNTS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="render-check render-wide">
              <input type="checkbox" checked={denoise} disabled={!support.ok} onChange={(e) => setDenoise(e.target.checked)} />
              Reduce noise
            </label>
            <p className="render-notes render-wide">
              {session && `${visible.length} parts, ${formatCount(session.triangles)} triangles. `}
              {session && session.simplified > 0 && `${session.simplified} parts use simplified meshes to keep the render fast. `}
              {session && session.missing.length > 0 && `${session.missing.length} part${session.missing.length > 1 ? "s" : ""} could not be loaded and ${session.missing.length > 1 ? "are" : "is"} left out. `}
              More samples give a smoother image but take longer.{touch && " Rendering on phones and tablets can be slow."}
            </p>
          </aside>
        </div>
        <footer className="render-foot">
          <div className="render-progress">
            <div className="render-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(status.fraction * 100)}>
              <div style={{ transform: `scaleX(${status.fraction})` }} />
            </div>
            <div className={`render-progress-text${error ? " render-error" : ""}`} data-testid="render-status">
              {status.text}
            </div>
          </div>
          {ready && !stats.done && (
            <button className="btn" onClick={() => setRunning(!running)}>
              {running ? <Square size={14} /> : <Play size={14} />}
              {running ? "Stop" : "Resume"}
            </button>
          )}
          <button className="btn primary" onClick={download} disabled={!ready || stats.samples < 1}>
            <Download size={16} />
            Download PNG
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

export default RenderDialog;

function Segmented<T extends string>(props: { label: string; value: T; options: { id: T; label: string }[]; disabled?: boolean; onChange: (v: T) => void }) {
  return (
    <div className="render-field render-wide" role="group" aria-label={props.label}>
      <span>{props.label}</span>
      <div className="render-seg">
        {props.options.map((o) => (
          <button key={o.id} type="button" aria-pressed={props.value === o.id} disabled={props.disabled} onClick={() => props.onChange(o.id)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function statusOf(s: {
  support: ReturnType<typeof checkRenderSupport>;
  error: string | null;
  empty: boolean;
  session: RenderSession | null;
  load: { stage: LoadStage | "start"; progress: number };
  stats: Stats;
  running: boolean;
  target: number;
}): { text: string; fraction: number } {
  if (!s.support.ok) return { text: s.support.reason, fraction: 0 };
  if (s.error) return { text: s.error, fraction: 0 };
  if (s.empty) return { text: "Nothing to render: the model has no visible parts.", fraction: 0 };
  if (!s.session) {
    if (s.load.stage === "start") return { text: "Loading the renderer…", fraction: 0 };
    if (s.load.stage === "parts") return { text: `Loading parts… ${Math.round(s.load.progress * 100)} %`, fraction: s.load.progress * 0.5 };
    return { text: `Preparing the scene… ${Math.round(s.load.progress * 100)} %`, fraction: 0.5 + s.load.progress * 0.5 };
  }
  const { samples, elapsed, compiling, done } = s.stats;
  const n = Math.floor(samples);
  const fraction = Math.min(1, samples / s.target);
  if (done) return { text: `Done: ${s.target} samples in ${formatTime(elapsed)}`, fraction: 1 };
  if (compiling && samples === 0) return { text: "Compiling shaders…", fraction: 0 };
  if (!s.running) return { text: `Stopped at ${n} / ${s.target} samples`, fraction };
  const left = samples >= 1 ? (elapsed / samples) * (s.target - samples) : 0;
  return { text: `Rendering: ${n} / ${s.target} samples${left ? `, about ${formatTime(left)} left` : ""}`, fraction };
}

function formatTime(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, "0")} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

function formatCount(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e3 ? `${Math.round(n / 1e3)} k` : String(Math.round(n));
}
