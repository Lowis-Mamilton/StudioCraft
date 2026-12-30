// Kits (ADR 0011): the parts of a MATRIX set, for kit mode. Quantities are
// null where the set's contents are not known yet: the part is in the set,
// with no limit.

import { useSyncExternalStore } from "react";

export interface Kit {
  id: string;
  name: string;
  /** Store product code of the set. */
  product: string | null;
  source?: string;
  parts: { part: string; qty: number | null }[];
  /** Palette entries with no part in the library (shown, not placeable). */
  missing?: string[];
}

export interface KitFile {
  kits: Kit[];
}

export async function loadKits(): Promise<Kit[]> {
  try {
    const r = await fetch(new URL("kits/index.json", document.baseURI));
    if (!r.ok) return [];
    return ((await r.json()) as KitFile).kits ?? [];
  } catch {
    return [];
  }
}

// ---- The person's own quantities, kept on this device ---------------------

type OwnCounts = Record<string, Record<string, number>>;
const KEY = "studiocraft-kit-counts";
const listeners = new Set<() => void>();
let own: OwnCounts = readOwn();

function readOwn(): OwnCounts {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? "{}") as OwnCounts) ?? {};
  } catch {
    return {};
  }
}

/** Sets how many of a part the person has in a set; null goes back to the set's own quantity. */
export function setOwnCount(kit: string, part: string, qty: number | null): void {
  const counts = { ...own[kit] };
  if (qty === null) delete counts[part];
  else counts[part] = qty;
  own = { ...own, [kit]: counts };
  try {
    localStorage.setItem(KEY, JSON.stringify(own));
  } catch {
    // Private browsing: the quantities last until the page is closed.
  }
  for (const fn of listeners) fn();
}

export const useOwnCounts = (): OwnCounts =>
  useSyncExternalStore(
    (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    () => own,
  );

export interface KitUse {
  part: string;
  used: number;
  /** null: in the kit with no known limit; 0: not in the kit. */
  qty: number | null;
}

/** How many of each part the model uses against the kit. */
export function kitUsage(kit: Kit, usedParts: Iterable<string>): Map<string, KitUse> {
  const out = new Map<string, KitUse>();
  for (const p of kit.parts) out.set(p.part, { part: p.part, used: 0, qty: own[kit.id]?.[p.part] ?? p.qty });
  for (const part of usedParts) {
    const u = out.get(part) ?? { part, used: 0, qty: 0 };
    u.used++;
    out.set(part, u);
  }
  return out;
}

export const overLimit = (u: KitUse) => u.qty !== null && u.used > u.qty;
