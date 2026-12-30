// Parts palette: categories, search and rendered thumbnails. Click (or tap)
// a part to place it; on desktop a part can also be dragged into the view.

import { ListChecks, PackageCheck, Search, X } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Library, LibraryPart } from "../library/library";
import { createPortal } from "react-dom";
import { type KitUse, overLimit, useOwnCounts } from "../library/kits";
import { Thumb } from "./BomDialog";
import { KitCounts } from "./KitCounts";
import { thumbnailUrl } from "../library/thumbnails";

interface Props {
  library: Library;
  touch: boolean;
  onPick: (part: LibraryPart, e: React.PointerEvent) => void;
  /** Kit mode (ADR 0011): the chosen kit, how much of it the model uses, and how to change it. */
  kitId?: string | null;
  usage?: Map<string, KitUse> | null;
  onKit?: (id: string | null) => void;
}

const ALL = "All parts";
/** Opened first: the parts most models start with. */
const FIRST = "L SHAPED BEAM";

/** Brings the open category into view when the rail appears. */
const showActive = (rail: HTMLElement | null) => rail?.querySelector(".active")?.scrollIntoView({ block: "center", inline: "center" });

export function Palette({ library, touch, onPick, kitId = null, usage = null, onKit }: Props) {
  const [query, setQuery] = useState("");
  const kit = kitId ? (library.kits.find((k) => k.id === kitId) ?? null) : null;
  const [category, setCategory] = useState<string>((library.categories.find((c) => c.name === FIRST) ?? library.categories[0])?.name ?? ALL);
  const q = query.trim().toLowerCase();
  const parts = useMemo(() => {
    const words = q.split(/\s+/).filter(Boolean);
    const pool = kit
      ? kit.parts.flatMap((k) => library.parts.get(k.part) ?? [])
      : q || category === ALL
        ? [...library.parts.values()]
        : (library.categories.find((c) => c.name === category)?.parts ?? []);
    return words.length ? pool.filter((p) => words.every((w) => p.search.includes(w))) : pool;
  }, [library, category, q, kit]);

  const [counting, setCounting] = useState(false);
  const own = useOwnCounts();
  const unknown = kit?.parts.some((p) => p.qty === null && own[kit.id]?.[p.part] === undefined);

  return (
    <div className={`palette ${!q && !kit ? "with-rail" : ""}`}>
      {!q && !kit && (
        <nav className="rail" aria-label="Part categories" ref={showActive}>
          {[...library.categories.map((c) => ({ name: c.name, count: c.parts.length, part: c.parts[Math.floor(c.parts.length / 2)]!.id })), { name: ALL, count: library.parts.size, part: null }].map((c) => (
            <button key={c.name} className={c.name === category ? "active" : ""} aria-pressed={c.name === category} title={`${titleCase(c.name)}, ${c.count} parts`} onClick={() => setCategory(c.name)}>
              {c.part ? <Thumb library={library} part={c.part} /> : <span className="bom-thumb rail-all">{c.count}</span>}
              <span>{titleCase(c.name)}</span>
            </button>
          ))}
        </nav>
      )}
      <div className="palette-main">
      {library.kits.length > 0 && onKit && (
        <label className="palette-kit" title="Kit mode: only the parts of a MATRIX set">
          <PackageCheck size={16} aria-hidden />
          <select value={kitId ?? ""} onChange={(e) => onKit(e.target.value || null)} aria-label="Kit">
            <option value="">All MATRIX parts</option>
            {library.kits.map((k) => (
              <option key={k.id} value={k.id}>
                {k.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {kit && (
        <button className="btn" onClick={() => setCounting(true)}>
          <ListChecks size={16} /> What's in your box
        </button>
      )}
      <div className="palette-search">
        <Search size={16} aria-hidden />
        <input type="search" placeholder="Search parts" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search parts" />
        {query && (
          <button className="icon-btn ghost" onClick={() => setQuery("")} aria-label="Clear search">
            <X size={16} />
          </button>
        )}
      </div>
      {unknown && <p className="palette-note">Some quantities of this set are not known. Enter yours to see what is left.</p>}
      {kit && !!kit.missing?.length && <p className="palette-note">Not in the parts library yet: {kit.missing.map((m) => m.replace(/^\S+\s/, "")).join(", ")}.</p>}
      {library.catalog !== "live" && (
        <p className="palette-note">{library.catalog === "cached" ? "Offline: product names from the last visit." : "Store catalog unavailable: showing file names."}</p>
      )}
      <div className="palette-grid" role="list">
        {parts.map((p) => (
          <Tile key={p.id} part={p} touch={touch} onPick={onPick} use={usage?.get(p.id)} />
        ))}
        {!parts.length && (
          <p className="palette-note">
            No parts match “{query}”. Try a shorter word or a product code{kit ? ", or switch to all MATRIX parts" : ""}.
          </p>
        )}
      </div>
      </div>
      {kit && counting && createPortal(<KitCounts kit={kit} library={library} onClose={() => setCounting(false)} />, document.querySelector(".app") ?? document.body)}
    </div>
  );
}

const Tile = memo(function Tile({ part, touch, onPick, use }: { part: LibraryPart; touch: boolean; onPick: Props["onPick"]; use?: KitUse }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        thumbnailUrl(part)
          .then((url) => alive && setSrc(url))
          .catch(() => {});
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [part]);
  return (
    <button
      ref={ref}
      role="listitem"
      className="tile"
      title={`${part.name}\n${part.productCode ?? part.id}`}
      data-part={part.id}
      onPointerDown={(e) => {
        if (!touch && e.button === 0) onPick(part, e);
      }}
      onClick={(e) => {
        if (touch) onPick(part, e as unknown as React.PointerEvent);
      }}
    >
      <span className="tile-img">{src ? <img src={src} alt="" draggable={false} /> : <span className="tile-placeholder" />}</span>
      {use && (use.used > 0 || use.qty !== null) && (
        <span className={`tile-use ${overLimit(use) ? "over" : ""}`} title={use.qty === null ? `${use.used} in the model` : `${use.used} of ${use.qty} in the kit`}>
          {use.qty === null ? `×${use.used}` : `${use.used}/${use.qty}`}
        </span>
      )}
      <span className="tile-code">
        {part.productCode ?? part.id}
        {!part.productCode && <span className="tile-unsold" title="The store does not sell this one">not sold</span>}
      </span>
      <span className="tile-name">{part.name}</span>
    </button>
  );
});

export const titleCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s&/-])\w/g, (m) => m.toUpperCase()) : s);
