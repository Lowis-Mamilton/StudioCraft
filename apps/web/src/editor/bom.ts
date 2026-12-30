// Bill of materials (ADR 0011): the model's parts counted by store product.
// Pure, so it is unit-tested; the dialog and exports build on it.

export interface BomSource {
  part: string;
  product: string | null;
}

export interface BomInfo {
  name: string;
  category: string;
  price?: number;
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
  /** How many the model uses. */
  qty: number;
  /** What to order: at least the store's minimum order quantity. */
  orderQty: number;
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
 * Counts parts by product. A product made of several part files (a left and a
 * right bracket sold as one set) counts as many sets as its most used file.
 */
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
    const qty = Math.max(...counts.values());
    const i = info(parts[0]!, product);
    const orderQty = product ? Math.max(qty, i.moq ?? 1) : qty;
    const price = product && i.price ? i.price : null;
    rows.push({ key, product, parts, name: i.name, category: i.category, qty, orderQty, price, subtotal: price === null ? null : price * orderQty });
  }
  rows.sort((a, b) => (a.product ? 0 : 1) - (b.product ? 0 : 1) || a.key.localeCompare(b.key, "en", { numeric: true }));
  return {
    rows,
    pieces,
    total: rows.reduce((s, r) => s + (r.subtotal ?? 0), 0),
    unpriced: rows.filter((r) => r.product && r.subtotal === null).length,
  };
}

/** The store's "#cart/<code>:<qty>,…" route for the rows that are store products. */
export function cartHash(bom: Bom): string {
  return "#cart/" + bom.rows.filter((r) => r.product).map((r) => `${encodeURIComponent(r.product!)}:${r.orderQty}`).join(",");
}
