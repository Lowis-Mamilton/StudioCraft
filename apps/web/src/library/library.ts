// The builder's parts library: parts/index.json (3D and connectors, ADR 0002)
// merged with the shared MATRIX catalog (products.json, categories.json,
// ADR 0003). Part files with connectors are loaded on demand.

import { type Category, packOf, type Product } from "../parts/catalog";
import type { PartConnector, PartFile, PartIndex, Vec3 } from "../parts/partFile";
import { type Kit, loadKits } from "./kits";

/** Where the MATRIX store publishes its catalog (same GitHub Pages host as StudioCraft). */
export const CATALOG_BASE = "https://lowis-mamilton.github.io/MATRIX-BOM-GENERATOR/";
export const NOT_IN_STORE = "Not in store";
export const OTHER = "Other";

export interface LibraryPart {
  id: string;
  productCode: string | null;
  name: string;
  /** Store category; parts without a product get theirs in the parts admin (ADR 0015). */
  category: string;
  /** Colours changed in the parts admin. */
  paint?: Record<string, string>;
  /** Lower-case text the palette search matches against. */
  search: string;
  glb: string;
  lod: string;
  bounds: { min: Vec3; max: Vec3 };
  triangles: number;
}

export interface LibraryCategory {
  name: string;
  parts: LibraryPart[];
}

export interface Library {
  parts: Map<string, LibraryPart>;
  categories: LibraryCategory[];
  /** Where the catalog came from: the store, the offline copy, or nowhere (part names only). */
  catalog: "live" | "cached" | "none";
  /** MATRIX sets for kit mode (ADR 0011). */
  kits: Kit[];
  /** Store products by code (also those without a 3D part): price per pack in NT$, pieces per pack, minimum packs. */
  products: Map<string, { name: string; price?: number; pack: number; moq: number }>;
}

const num = (v: unknown) => {
  const n = Number(v);
  return v !== undefined && v !== null && v !== "" && Number.isFinite(n) ? n : undefined;
};

export interface CatalogData {
  products: Product[];
  categories: Category[];
}

/** Builds the palette from the parts index and the catalog (pure, for tests). */
export function buildLibrary(index: PartIndex, catalog: CatalogData | null, source: Library["catalog"], kits: Kit[] = []): Library {
  const byCode = new Map((catalog?.products ?? []).map((p) => [p.code, p]));
  const parts = new Map<string, LibraryPart>();
  const groups = new Map<string, LibraryPart[]>();
  for (const e of index.parts) {
    const product = e.productCode ? byCode.get(e.productCode) : undefined;
    const category = product?.category ?? e.category ?? (e.productCode ? OTHER : NOT_IN_STORE);
    // A product split over several STEP files (left / right) keeps the file's suffix.
    const name = product && !/\(.+\)$/.test(e.name) ? product.name : e.name;
    const part: LibraryPart = {
      id: e.id,
      productCode: e.productCode,
      name,
      category,
      ...(e.paint ? { paint: e.paint } : {}),
      search: [e.id, e.productCode ?? "", name, category].join(" ").toLowerCase(),
      glb: e.glb,
      lod: e.lod,
      bounds: e.bounds,
      triangles: e.triangles,
    };
    parts.set(e.id, part);
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(part);
  }
  const order = (catalog?.categories ?? []).map((c) => c.name);
  const rank = (name: string) => {
    if (name === NOT_IN_STORE) return Number.MAX_SAFE_INTEGER;
    if (name === OTHER) return Number.MAX_SAFE_INTEGER - 1;
    const i = order.indexOf(name);
    return i < 0 ? order.length : i;
  };
  const categories = [...groups.entries()]
    .map(([name, list]) => ({ name, parts: list.sort((a, b) => Number(!a.productCode) - Number(!b.productCode) || (a.productCode ?? a.id).localeCompare(b.productCode ?? b.id, "en", { numeric: true })) }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
  const products = new Map((catalog?.products ?? []).map((p) => [p.code, { name: p.name, price: num(p.price), ...packOf(p) }]));
  return { parts, categories, catalog: source, kits, products };
}

const CACHE = "studiocraft-catalog-v1";

/** The store's catalog, falling back to the last copy that loaded. */
export async function loadCatalog(base = CATALOG_BASE, patience = 3000, firstPatience = 10_000): Promise<{ data: CatalogData | null; source: Library["catalog"] }> {
  const urls = { products: `${base}products.json`, categories: `${base}categories.json` };
  const cache = typeof caches !== "undefined" ? await caches.open(CACHE).catch(() => null) : null;
  const live = async (): Promise<{ data: CatalogData; source: "live" }> => {
    const [p, c] = await Promise.all([fetch(urls.products, { cache: "no-cache" }), fetch(urls.categories, { cache: "no-cache" })]);
    if (!p.ok || !c.ok) throw new Error(`catalog: HTTP ${p.status} / ${c.status}`);
    const data: CatalogData = { products: await p.clone().json(), categories: await c.clone().json() };
    await Promise.all([cache?.put(urls.products, p), cache?.put(urls.categories, c)]);
    return { data, source: "live" };
  };
  const [p, c] = await Promise.all([cache?.match(urls.products), cache?.match(urls.categories)]);
  const none = { data: null, source: "none" as const };
  // The first time there is nothing to fall back on but the parts' own names: wait longer, but not for ever.
  if (!p || !c) return Promise.race([live().catch(() => none), new Promise<typeof none>((resolve) => setTimeout(resolve, firstPatience, none))]);
  // On a slow line, start with the last copy; the new one is kept for next time.
  const late = new Promise<null>((resolve) => setTimeout(resolve, patience, null));
  const fresh = await Promise.race([live().catch(() => null), late]);
  return fresh ?? { data: { products: await p.json(), categories: await c.json() }, source: "cached" };
}

/** Base URL of the part files, next to the page (works under the Pages project path). */
export const partsBase = () => new URL("parts/", document.baseURI).href;

export async function loadLibrary(): Promise<Library> {
  const [indexRes, catalog, kits] = await Promise.all([fetch(`${partsBase()}index.json`), loadCatalog(), loadKits()]);
  if (!indexRes.ok) throw new Error(`parts/index.json: HTTP ${indexRes.status}`);
  return buildLibrary((await indexRes.json()) as PartIndex, catalog.data, catalog.source, kits);
}

const partFiles = new Map<string, Promise<PartFile>>();

/** Reads a file of the parts folder; a broken connection is tried again twice, a missing file is not. */
export async function readPart<T>(file: string, read: (r: Response) => Promise<T>, pause = 1000): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let missing = false;
    try {
      const r = await fetch(`${partsBase()}${encodeURIComponent(file)}`);
      missing = r.status >= 400 && r.status < 500;
      if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
      return await read(r);
    } catch (e) {
      if (missing || attempt === 3) throw e;
      await new Promise((resolve) => setTimeout(resolve, pause * attempt));
    }
  }
}

/** The part file (connectors) of one part, fetched once. */
export function loadPartFile(id: string): Promise<PartFile> {
  let p = partFiles.get(id);
  if (!p) {
    p = readPart(`${id}.json`, (r) => r.json() as Promise<PartFile>);
    p.catch(() => partFiles.delete(id));
    partFiles.set(id, p);
  }
  return p;
}

const loadedConnectors = new Map<string, PartConnector[]>();

/** Connectors of a part already loaded with `ensureConnectors` (empty until then). */
export const connectorsOf = (id: string): PartConnector[] => loadedConnectors.get(id) ?? [];

export async function ensureConnectors(ids: Iterable<string>): Promise<void> {
  await Promise.all(
    [...new Set(ids)]
      .filter((id) => !loadedConnectors.has(id))
      .map(async (id) => {
        const file = await loadPartFile(id);
        loadedConnectors.set(id, file.connectors);
      }),
  );
}
