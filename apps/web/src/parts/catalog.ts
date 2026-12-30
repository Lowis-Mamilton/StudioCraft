// Maps the shared MATRIX product catalog (MATRIX-BOM-GENERATOR/products.json)
// onto the STEP files in its cad/ folder. ADR 0003.

import { partIdFromFile } from "./partFile";

/** The products.json fields StudioCraft reads. */
export interface Product {
  code: string;
  name: string;
  category: string;
  subCategory?: string;
  /** Numbers in products.json are often strings ("400"). */
  price?: number | string;
  weight?: number | string;
  /** Pieces in one sales unit; price, moq and cart quantities count units. */
  pack?: number | string;
  /** Minimum order quantity in the store, in units. */
  moq?: number | string;
  specs?: Record<string, string>;
  eol?: boolean;
  /** Explicit CAD file names in cad/; replaces the <code>.step lookup. */
  cad?: string[];
  /** The product needs no CAD (bundles, cables). */
  cadNA?: boolean;
}

export interface Category {
  name: string;
  sub?: string[];
}

/**
 * Pieces per sales unit and the minimum number of units. Catalogs without a
 * `pack` field say it in the Notes spec ("Pack of 6", "100 pcs / pack"), and
 * gave screws the pack size as their minimum, which would mean 100 packs.
 */
export function packOf(p: Pick<Product, "pack" | "moq" | "specs">): { pack: number; moq: number } {
  const whole = (v: unknown) => Math.max(1, Math.floor(Number(v)) || 1);
  const moq = whole(p.moq);
  if (p.pack !== undefined) return { pack: whole(p.pack), moq };
  const m = /\b(?:pack|set) of (\d+)|(\d+) ?pcs \/ ?(?:pack|set)/i.exec(p.specs?.Notes ?? "");
  const pack = whole(m?.[1] ?? m?.[2]);
  return { pack, moq: pack > 1 && moq === pack ? 1 : moq };
}

/** One STEP file to convert into a part. */
export interface PartSource {
  id: string;
  stepFile: string;
  productCode: string | null;
  name: string;
  category: string | null;
}

export interface CatalogMapping {
  sources: PartSource[];
  /** Products that should have CAD but have no STEP file yet. */
  missingStep: Product[];
  /** `cad` entries in products.json naming files that are not in cad/. */
  brokenCadLinks: { code: string; file: string }[];
  /** Products marked as needing no CAD. */
  notApplicable: Product[];
}

const normalize = (stem: string) => stem.trim().toLowerCase();
const stemOf = (file: string) => file.replace(/\.(step|stp)$/i, "");
const isStep = (file: string) => /\.(step|stp)$/i.test(file);

/**
 * Same resolution order as the store: `cadNA`, then the explicit `cad` list,
 * then `<code>.step` / `.STEP` (matched ignoring case and stray spaces).
 * STEP files no product points at become parts without a product code.
 */
export function mapCatalog(products: Product[], stepFiles: string[]): CatalogMapping {
  const steps = stepFiles.filter(isStep);
  const byStem = new Map<string, string>();
  for (const f of steps) {
    if (!byStem.has(normalize(stemOf(f)))) byStem.set(normalize(stemOf(f)), f);
  }
  const present = new Set(steps);
  const used = new Set<string>();
  const sources: PartSource[] = [];
  const missingStep: Product[] = [];
  const notApplicable: Product[] = [];
  const brokenCadLinks: { code: string; file: string }[] = [];

  for (const p of products) {
    if (p.cadNA) {
      notApplicable.push(p);
      continue;
    }
    for (const f of p.cad ?? []) {
      if (!present.has(f)) brokenCadLinks.push({ code: p.code, file: f });
    }
    const files = p.cad ? p.cad.filter((f) => present.has(f) && isStep(f)) : [byStem.get(normalize(p.code))].filter((f): f is string => !!f);
    if (files.length === 0) {
      missingStep.push(p);
      continue;
    }
    for (const f of files) {
      if (used.has(f)) continue;
      used.add(f);
      const suffix = files.length > 1 ? ` (${stemOf(f).trim()})` : "";
      sources.push({ id: partIdFromFile(f), stepFile: f, productCode: p.code, name: p.name + suffix, category: p.category });
    }
  }
  for (const f of steps) {
    if (!used.has(f)) {
      sources.push({ id: partIdFromFile(f), stepFile: f, productCode: null, name: stemOf(f).trim(), category: null });
    }
  }
  sources.sort((a, b) => a.id.localeCompare(b.id));
  return { sources, missingStep, notApplicable, brokenCadLinks };
}
