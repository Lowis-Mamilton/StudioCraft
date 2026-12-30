// The printed pages on screen (ADR 0012): the same elements the PDF gets, as
// SVG in millimetres. Pictures turn when dragged; number, parts box and note
// move.

import { ChevronLeft, ChevronRight, Hand, Rotate3d } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Model, Step } from "../editor/model";
import { type BookPictures, PRINT_COLORS, PRINT_FONT, type Section } from "./book";
import { type El, type Handle, type Page, PAPERS } from "./bookPages";

/** Screen pictures: pixels per mm of paper. */
const PX = 6;
const PX_DRAGGING = 3;

export interface PreviewProps {
  model: Model;
  sections: Section[];
  pictures: BookPictures;
  pages: Page[];
  page: number;
  setPage: (page: number) => void;
  /** The chosen step, counted through the whole booklet. */
  step: number;
  setStep: (step: number) => void;
  stepAt: (step: number) => Step | undefined;
  /** Shows a change while dragging (null: none). */
  setDraft: (draft: { step: number; patch: Partial<Step> } | null) => void;
  patch: (step: number, patch: Partial<Step>) => void;
}

function Shot({ el, p, fast, first }: { el: Extract<El, { type: "image" }>; p: PreviewProps; fast: boolean; first: boolean }) {
  const px = fast ? PX_DRAGGING : PX;
  const key = p.pictures.key(p.model, p.sections, el.picture, el.w * px, el.h * px);
  const [url, setUrl] = useState<string | null>(() => p.pictures.cached(key) ?? null);
  const args = useRef(p);
  args.current = p;
  useEffect(() => {
    let live = true;
    const { pictures, model, sections } = args.current;
    void pictures.get(model, sections, el.picture, el.w * px, el.h * px, { wanted: () => live, first }).then(
      (u) => live && u && setUrl(u),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // The key says everything the picture depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (url) return <image href={url} x={el.x} y={el.y} width={el.w} height={el.h} />;
  return (
    <>
      <rect x={el.x} y={el.y} width={el.w} height={el.h} fill="transparent" />
      {el.handle === "picture" && (
        <text className="book-wait" x={el.x + el.w / 2} y={el.y + el.h / 2} fontSize={4} textAnchor="middle" fill={PRINT_COLORS.ink}>
          Loading picture…
        </text>
      )}
    </>
  );
}

function PageSvg({ page, p, fast = -1, first = false, children, ...rest }: { page: Page; p: PreviewProps; fast?: number; /** Drawn before the others. */ first?: boolean; children?: React.ReactNode } & React.SVGProps<SVGSVGElement>) {
  const paper = PAPERS[p.model.booklet?.paper ?? "a4"];
  return (
    <svg viewBox={`0 0 ${paper.w} ${paper.h}`} fontFamily={PRINT_FONT} {...rest}>
      <rect width={paper.w} height={paper.h} fill={PRINT_COLORS.white} />
      {page.els.map((e, i) => {
        const data = e.handle ? { "data-handle": e.handle, "data-step": e.step } : {};
        return (
          <g key={`${i}:${e.type}`} {...data}>
            {e.type === "image" ? (
              <Shot key={Object.values(e.picture).join()} el={e} p={p} fast={e.handle === "picture" && e.step === fast} first={first} />
            ) : e.type === "box" ? (
              <rect x={e.x} y={e.y} width={e.w} height={e.h} rx={e.r} fill={e.fill ? PRINT_COLORS[e.fill] : "none"} stroke={e.stroke ? PRINT_COLORS[e.stroke] : "none"} strokeWidth={0.25} />
            ) : (
              <text x={e.x} y={e.y} fontSize={e.pt * 0.3528} fontWeight={e.bold ? 700 : 400} fill={PRINT_COLORS[e.color]} textAnchor={e.align === "right" ? "end" : "start"}>
                {e.text}
              </text>
            )}
          </g>
        );
      })}
      {children}
    </svg>
  );
}

/** Turns a view direction by degrees: right around the model, and up over it. */
export function turnView(view: [number, number, number], right: number, up: number): [number, number, number] {
  const r = Math.hypot(...view) || 1;
  const rad = Math.PI / 180;
  const azimuth = Math.atan2(view[0], view[2]) + right * rad;
  const height = Math.min(89, Math.max(-89, Math.asin(view[1] / r) / rad + up)) * rad;
  return [Math.sin(azimuth) * Math.cos(height), Math.sin(height), Math.cos(azimuth) * Math.cos(height)].map((v) => Math.round(v * 1000) / 1000) as [number, number, number];
}

export const FIRST_VIEW: [number, number, number] = [1, 0.85, 1.15];

export function BookPreview(p: PreviewProps) {
  const [mode, setMode] = useState<"turn" | "move">("turn");
  const [dragging, setDragging] = useState(-1);
  const strip = useRef<HTMLDivElement>(null);
  const page = p.pages[p.page];
  const paper = PAPERS[p.model.booklet?.paper ?? "a4"];

  useEffect(() => {
    strip.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [p.page]);

  const down = (e: React.PointerEvent<SVGSVGElement>) => {
    const g = (e.target as Element).closest<SVGGElement>("[data-handle]");
    if (!g || e.button !== 0) return;
    const handle = g.dataset.handle as Handle;
    const step = Number(g.dataset.step);
    const from = p.stepAt(step);
    if (!from) return;
    p.setStep(step);
    const svg = e.currentTarget;
    svg.setPointerCapture(e.pointerId);
    const perPx = paper.w / svg.getBoundingClientRect().width;
    const el = page?.els.find((x) => x.handle === "picture" && x.step === step) as Extract<El, { type: "image" }> | undefined;
    const start = { x: e.clientX, y: e.clientY };
    let change: Partial<Step> | null = null;
    const moved = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!change && Math.hypot(dx, dy) < 4) return;
      const round = (v: number, to: number) => Math.round(v * to) / to;
      if (handle !== "picture") {
        const was = from.move?.[handle] ?? [0, 0];
        change = { move: { ...from.move, [handle]: [round(was[0] + dx * perPx, 10), round(was[1] + dy * perPx, 10)] } };
      } else if (mode === "turn") change = { view: turnView(from.view ?? FIRST_VIEW, -dx * 0.5, dy * 0.5) };
      else if (el) change = { shift: [round((from.shift?.[0] ?? 0) + (dx * perPx) / el.w, 1000), round((from.shift?.[1] ?? 0) + (dy * perPx) / el.h, 1000)] };
      setDragging(step);
      p.setDraft({ step, patch: change! });
    };
    const end = (ev: PointerEvent) => {
      svg.removeEventListener("pointermove", moved);
      svg.removeEventListener("pointerup", end);
      svg.removeEventListener("pointercancel", end);
      setDragging(-1);
      if (change && ev.type === "pointerup") p.patch(step, change);
      else p.setDraft(null);
    };
    svg.addEventListener("pointermove", moved);
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
  };

  if (!page) return <div className="book" />;
  const chosen = page.els.find((e) => e.handle === "picture" && e.step === p.step) as Extract<El, { type: "image" }> | undefined;
  return (
    <div className="book" aria-label="Page preview">
      <div className="book-bar">
        <button className="icon-btn" onClick={() => p.setPage(p.page - 1)} disabled={p.page <= 0} aria-label="Previous page">
          <ChevronLeft size={20} />
        </button>
        <span data-testid="page-count">
          Page {p.page + 1} / {p.pages.length}
        </span>
        <button className="icon-btn" onClick={() => p.setPage(p.page + 1)} disabled={p.page >= p.pages.length - 1} aria-label="Next page">
          <ChevronRight size={20} />
        </button>
        {page.kind === "steps" && (
          <div className="segmented" role="group" aria-label="Dragging a picture">
            <button aria-pressed={mode === "turn"} onClick={() => setMode("turn")} title="Dragging a picture turns the model">
              <Rotate3d size={16} /> Turn
            </button>
            <button aria-pressed={mode === "move"} onClick={() => setMode("move")} title="Dragging a picture moves it on the page">
              <Hand size={16} /> Move
            </button>
          </div>
        )}
      </div>
      <div className="book-stage" style={{ "--paper": paper.w / paper.h } as React.CSSProperties}>
        <PageSvg page={page} p={p} first fast={dragging} className={`book-page mode-${mode}`} onPointerDown={down} data-testid="book-page">
          {chosen && <rect className="book-chosen" x={chosen.x} y={chosen.y} width={chosen.w} height={chosen.h} rx={1.5} />}
        </PageSvg>
      </div>
      <div className="book-strip" ref={strip}>
        {p.pages.map((pg, i) => (
          <button key={i} aria-label={`Page ${i + 1}`} aria-current={i === p.page ? "page" : undefined} onClick={() => p.setPage(i)}>
            <PageSvg page={pg} p={p} />
            <span>{pg.kind === "cover" ? "Cover" : i + 1}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
