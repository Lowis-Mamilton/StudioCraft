// Parts palette: categories, search and rendered thumbnails. Click (or tap)
// a part to place it; on desktop a part can also be dragged into the view.

import { PackageCheck, Search, X } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { Library, LibraryPart } from "../library/library";
import { type KitUse, overLimit } from "../library/kits";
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

  return (
    <div className="palette">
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
      <div className="palette-search">
        <Search size={16} aria-hidden />
        <input type="search" placeholder="Search parts" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search parts" />
        {query && (
          <button className="icon-btn ghost" onClick={() => setQuery("")} aria-label="Clear search">
            <X size={16} />
          </button>
        )}
      </div>
      {kit && kit.parts.every((p) => p.qty === null) && <p className="palette-note">This kit's quantities are not known yet, so there are no limits.</p>}
      {kit && !!kit.missing?.length && <p className="palette-note">Not in the parts library yet: {kit.missing.map((m) => m.replace(/^\S+\s/, "")).join(", ")}.</p>}
      {!q && !kit && (
        <select className="palette-category" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
          {library.categories.map((c) => (
            <option key={c.name} value={c.name}>
              {titleCase(c.name)} ({c.parts.length})
            </option>
          ))}
          <option value={ALL}>{ALL}</option>
        </select>
      )}
      {library.catalog !== "live" && (
        <p className="palette-note">{library.catalog === "cached" ? "Offline: product names from the last visit." : "Store catalog unavailable: showing file names."}</p>
      )}
      <div className="palette-grid" role="list">
        {parts.map((p) => (
          <Tile key={p.id} part={p} touch={touch} onPick={onPick} use={usage?.get(p.id)} />
        ))}
        {!parts.length && <p className="palette-note">No parts match “{query}”.</p>}
      </div>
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
      <span className="tile-code">{part.productCode ?? part.id}</span>
      <span className="tile-name">{part.name}</span>
    </button>
  );
});

export const titleCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s&/-])\w/g, (m) => m.toUpperCase()) : s);
