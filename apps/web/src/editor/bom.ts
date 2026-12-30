// Bill of materials (ADR 0011): the model's parts counted by store product.
// Pure, so it is unit-tested; the dialog and exports build on it.

export interface BomSource {
  part: string;
  product: string | null;
}

export interface BomInfo {
  name: string;
  category: string;
  /** Store price of one pack. */
  price?: number;
  /** Pieces per pack (default 1). */
  pack?: number;
  /** Fewest packs the store sells (default 1). */
  moq?: number;
}

export interface BomRow {
  /** Product code, or the part id for parts not in the store. */
  key: string;
  product: string | null;
  /** Part ids counted in this row (a product can be several STEP files, e.g. a left and right pair). */
  parts: string[];
  name: string;
  category: string;
  /** Pieces the model uses. */
  qty: number;
  /** Pieces in one pack. */
  pack: number;
  /** Packs to order: enough for the model, at least the store's minimum. */
  orderQty: number;
  /** Price of one pack. */
  price: number | null;
  /** price × orderQty, null when the price is unknown (0 in the store means "on request"). */
  subtotal: number | null;
}

export interface Bom {
  rows: BomRow[];
  /** Pieces in the model. */
  pieces: number;
  /** Sum of the known subtotals. */
  total: number;
  /** Rows whose price is unknown or on request. */
  unpriced: number;
}

/**
 * Packs that cover the counted part files. A pair's left and right files
 * ("…-L", "…-R") share the pack evenly, so the side used most decides; other
 * files of one product are variants of the same piece.
 */
function packsFor(counts: Map<string, number>, pack: number): number {
  let whole = 0;
  let packs = 0;
  for (const [part, n] of counts) {
    if (/-[LR]$/.test(part)) packs = Math.max(packs, Math.ceil(n / Math.max(1, Math.floor(pack / 2))));
    else whole += n;
  }
  return Math.max(packs, Math.ceil(whole / pack));
}

/** Counts parts by store product and works out the packs to order. */
export function buildBom(parts: Iterable<BomSource>, info: (part: string, product: string | null) => BomInfo): Bom {
  const byKey = new Map<string, { product: string | null; counts: Map<string, number> }>();
  let pieces = 0;
  for (const p of parts) {
    pieces++;
    const key = p.product ?? p.part;
    const row = byKey.get(key) ?? { product: p.product, counts: new Map<string, number>() };
    row.counts.set(p.part, (row.counts.get(p.part) ?? 0) + 1);
    byKey.set(key, row);
  }
  const rows: BomRow[] = [];
  for (const [key, { product, counts }] of byKey) {
    const parts = [...counts.keys()].sort();
    const qty = [...counts.values()].reduce((a, b) => a + b, 0);
    const i = info(parts[0]!, product);
    const pack = product ? (i.pack ?? 1) : 1;
    const orderQty = product ? Math.max(packsFor(counts, pack), i.moq ?? 1) : qty;
    const price = product && i.price ? i.price : null;
    rows.push({ key, product, parts, name: i.name, category: i.category, qty, pack, orderQty, price, subtotal: price === null ? null : price * orderQty });
  }
  rows.sort((a, b) => (a.product ? 0 : 1) - (b.product ? 0 : 1) || a.key.localeCompare(b.key, "en", { numeric: true }));
  return {
    rows,
    pieces,
    total: rows.reduce((s, r) => s + (r.subtotal ?? 0), 0),
    unpriced: rows.filter((r) => r.product && r.subtotal === null).length,
  };
}

/** The store's "#cart/<code>:<packs>,…" route for the rows that are store products. */
export function cartHash(bom: Bom): string {
  return "#cart/" + bom.rows.filter((r) => r.product).map((r) => `${encodeURIComponent(r.product!)}:${r.orderQty}`).join(",");
}

/** "2 packs" for products sold in packs, else the plain count. */
export const orderText = (r: BomRow) => (r.pack > 1 ? `${r.orderQty} ${r.orderQty === 1 ? "pack" : "packs"}` : String(r.orderQty));
