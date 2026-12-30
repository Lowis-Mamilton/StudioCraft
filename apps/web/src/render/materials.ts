// Render materials from a part's STEP colour, store category and name
// (ADR 0009). Pure: no DOM or WebGL, unit-tested.

import { NOT_IN_STORE, OTHER } from "../library/library";

export type Finish = "anodized" | "aluminium" | "blackAnodized" | "steel" | "blackOxide" | "plastic" | "rubber";

export interface RenderMaterialSpec {
  finish: Finish;
  /** sRGB hex, "#rrggbb". */
  color: string;
  metalness: number;
  roughness: number;
}

/** How each finish reflects light; `color` replaces the STEP colour when set. */
export const FINISHES: Record<Finish, { metalness: number; roughness: number; color?: string }> = {
  anodized: { metalness: 0.9, roughness: 0.35 },
  aluminium: { metalness: 0.95, roughness: 0.3 },
  blackAnodized: { metalness: 0.6, roughness: 0.4 },
  steel: { metalness: 1, roughness: 0.25, color: "#c4c8cc" },
  blackOxide: { metalness: 0.7, roughness: 0.45, color: "#2c2d30" },
  plastic: { metalness: 0, roughness: 0.45 },
  rubber: { metalness: 0, roughness: 0.9 },
};

/** Store categories whose parts are steel (screws, nuts, shafts). */
const STEEL = new Set(["SCREW", "NUT", "D SHAFT", "LEADSCREW"]);
/** Store categories whose parts are aluminium (beams, plates, brackets, hubs…). */
const ALUMINIUM = new Set([
  "L SHAPED BEAM", "C SHAPED BEAM", "FLAT BEAM", "BEAM JOINER", "GUSSET PLATE", "SPECIAL PLATE", "FLANGED PLATE",
  "BRACKET & ACCESSORY", "JOINER & COLLAR", "HUB", "BEARING TUBE", "WASHER & SPACER", "GEAR", "SYNCHRONOUS WHEEL",
  "LINEAR SLIDE", "CHAIN KIT",
]);

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/**
 * Dark (near black), grey (no hue; white when very light) or coloured, from an
 * sRGB hex. The limits are on linear light, where STEP colours split cleanly.
 */
export type Tone = "dark" | "grey" | "white" | "colour";

export function toneOf(hex: string): Tone {
  const [r, g, b] = rgb(hex).map(toLinear) as [number, number, number];
  const max = Math.max(r, g, b);
  const chroma = max - Math.min(r, g, b);
  if (max < 0.2) return "dark";
  if (chroma < 0.1) return max > 0.88 ? "white" : "grey";
  return "colour";
}

type Group = "steel" | "aluminium" | "other";

function groupOf(category: string, name: string): Group {
  if (STEEL.has(category)) return "steel";
  if (ALUMINIUM.has(category)) return "aluminium";
  // Without a store category (catalog offline, or not sold) guess from the name.
  if (category === OTHER || category === NOT_IN_STORE) {
    if (/screw|\bnut\b|bolt|shaft/i.test(name)) return "steel";
    if (/beam|plate|bracket|hub|collar|spacer|standoff|joiner/i.test(name)) return "aluminium";
  }
  return "other";
}

interface Probe {
  tone: Tone;
  group: Group;
  category: string;
  name: string;
}

/** First matching rule wins. */
const RULES: [when: (p: Probe) => boolean, finish: (p: Probe) => Finish][] = [
  // Tyres, mecanum rollers and timing belts.
  [(p) => p.tone === "dark" && (p.category === "WHEEL" || /tire|tyre|belt|rubber/i.test(p.name)), () => "rubber"],
  // Push rivets sold as nuts, nylon washers and inserts, plastic wheels.
  [(p) => /quick connector|staple/i.test(p.name), () => "plastic"],
  [(p) => /nylon|plastic/i.test(p.name) && !(p.group === "steel" && p.tone === "grey"), () => "plastic"],
  // Screws, nuts and shafts: steel, black oxide when dark.
  [(p) => p.group === "steel", (p) => (p.tone === "dark" ? "blackOxide" : "steel")],
  // Motor cans and metal gearboxes.
  [(p) => p.category === "MOTOR" && p.tone === "grey", () => "steel"],
  // Beams, plates, brackets, hubs, gears: bare aluminium, anodized when coloured.
  [(p) => p.group === "aluminium", (p) => (p.tone === "dark" ? "blackAnodized" : p.tone === "colour" ? "anodized" : "aluminium")],
  // Electronics, motors, wheels and everything else.
  [() => true, () => "plastic"],
];

/** The render material of one STEP colour of a part. */
export function materialFor(color: string, category: string, name = ""): RenderMaterialSpec {
  const hex = normalizeHex(color);
  const probe: Probe = { tone: toneOf(hex), group: groupOf(category, name), category, name };
  const finish = RULES.find(([when]) => when(probe))![1](probe);
  const f = FINISHES[finish];
  return { finish, color: f.color ?? adjust(hex, finish), metalness: f.metalness, roughness: f.roughness };
}

/** Parts with the same key share one material and one merged geometry. */
export const materialKey = (m: RenderMaterialSpec) => `${m.finish}${m.color}`;

/**
 * Real surfaces are never perfectly black or white: near-black colours are
 * lifted so rubber and black plastic still show their shape, and bare
 * aluminium is kept from being a perfect mirror.
 */
function adjust(hex: string, finish: Finish): string {
  const c = rgb(hex);
  const max = Math.max(...c);
  if (max < 0.16) return toHex(max === 0 ? [0.16, 0.16, 0.16] : c.map((v) => (v * 0.16) / max));
  if (finish === "aluminium" && max > 0.9) return toHex(c.map((v) => (v * 0.9) / max));
  return hex;
}

function normalizeHex(color: string): string {
  const h = color.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(h)) return `#${[...h].map((d) => d + d).join("")}`;
  if (/^[0-9a-f]{6}$/.test(h)) return `#${h}`;
  throw new Error(`Not a hex colour: ${color}`);
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function toHex(c: number[]): string {
  return `#${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("")}`;
}
