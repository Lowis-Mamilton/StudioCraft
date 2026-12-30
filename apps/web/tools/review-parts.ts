// Applies Claude's connector review (docs/reports/connector-review.md) to
// public/parts. The rules in crates/core find the standard holes and shafts;
// this adds what they cannot (TT motor shafts, servo splines, open servo ears,
// C-beam slot ends), removes false ones, and marks each part reviewed by Claude,
// or leaves it for a person with a note.
//
// Each run starts every part from the connectors the current rules find in its
// STEP file, then applies the decisions below, so it can be re-run after a rule
// change (run parts:convert first). Parts a person reviewed in the admin are
// never touched. Every edit states how many STEP features or connectors it
// expects to hit, so a STEP or rule change that moves them fails loudly instead
// of doing nothing.
//
//   pnpm parts:review [-- --catalog ../../../MATRIX-BOM-GENERATOR] [--dry]

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildIndex,
  type ConnectorKind,
  type FeatureInfo,
  nextId,
  type PartAnalysis,
  type PartConnector,
  type PartFile,
  type Vec3,
} from "../src/parts/partFile";
import { CORE_FINGERPRINT } from "../src/wasm/core/fingerprint";
import init, { analyze_step } from "../src/wasm/core/studiocraft_core.js";

type Range = [number, number];
type Geometry = Omit<PartConnector, "id" | "origin">;
/** STEP cylinders (as `analyze_step` reports them) to turn into connectors. */
interface FeatureMatch {
  concave: boolean;
  radius: Range;
  coverage?: Range;
  near?: Vec3;
  count: number;
}
interface ConnectorMatch {
  kind: ConnectorKind;
  radius?: Range;
  near?: Vec3;
  count: number;
}
type Edit =
  | { promote: FeatureMatch; to: ConnectorKind }
  | { add: Geometry }
  | { remove: ConnectorMatch }
  | { change: ConnectorMatch; set: Partial<Geometry> }
  /** Short Ø4.2 slots (two facing half-cylinders): a hole at the end on the 8 mm grid. */
  | { slotEnds: number };
interface Decision {
  edits?: Edit[];
  note?: string;
  /** Leave the part for a person ("auto" with the note) instead of marking it reviewed. */
  leave?: boolean;
}

const OPEN: Range = [270, 300]; // servo ears: holes open to one side
const FULL: Range = [300, 360];

const ttShaft = (near?: Vec3, count = 1): Edit => ({ promote: { concave: false, radius: [2.65, 2.72], near, count }, to: "tt_shaft" });
const microServo: Decision = {
  edits: [
    { promote: { concave: true, radius: [0.95, 1.05], coverage: OPEN, count: 2 }, to: "hole_m2" },
    { promote: { concave: false, radius: [2.45, 2.55], coverage: FULL, near: [8.7, 35.6, 6], count: 1 }, to: "servo_shaft" },
    // The horn screw comes with the servo; the spline is what a horn attaches to.
    { remove: { kind: "hole_m3_tapped", count: 1 } },
  ],
};
const quickConnector: Decision = { edits: [{ promote: { concave: false, radius: [2.05, 2.15], coverage: FULL, count: 1 }, to: "shaft4" }] };
const rivetBody: Decision = {
  edits: [
    { promote: { concave: false, radius: [1.85, 1.95], coverage: FULL, count: 1 }, to: "shaft4" },
    { remove: { kind: "hole_m3_tapped", count: 1 } },
  ],
  note: "Push rivet body: the shank goes into an M4 hole; the bore takes the rivet pin.",
};
const rivetPin: Decision = { leave: true, note: "Push rivet pin (Ø2.5): there is no connector kind for it going into the rivet body yet." };
const mgnRail = (bores: number, greasePort: boolean): Decision => ({
  edits: [
    { remove: { kind: "bore6", count: bores } }, // counterbores of the M3 rail holes
    ...(greasePort ? [{ remove: { kind: "hole_m4", count: 1 } } as Edit] : []), // carriage grease port
  ],
});
const notchedPlate = (near: Vec3): Decision => ({
  edits: [
    { change: { kind: "bore_d4", count: 1 }, set: { kind: "hole_m4" } },
    { promote: { concave: true, radius: [2.05, 2.15], coverage: [235, 250], near, count: 1 }, to: "hole_m4" },
  ],
  note: "Two M4 holes cut open by the plate edge (about 240° of the circle).",
});
const noKind = (what: string): Decision => ({ leave: true, note: `${what}: there is no connector kind for it yet.` });

const DECISIONS: Record<string, Decision> = {
  // Rules cannot see these: double-D or spline shafts, and holes open to one side.
  "TT-Motor": {
    edits: [
      // The shaft runs through the gearbox as one cylinder; its two exposed ends.
      { add: { kind: "tt_shaft", position: [0, 0, -27.8], axis: [0, 0, 1], length: 7.9, radius: 2.7 } },
      { add: { kind: "tt_shaft", position: [0, 0, 9.0], axis: [0, 0, -1], length: 7.9, radius: 2.7 } },
    ],
  },
  "TT-Motor---Blue": { edits: [ttShaft(undefined, 2)] },
  "MTT-MG001": { edits: [ttShaft(undefined, 2)] },
  // METT-MG001. Its STEP is an inside-out surface model, so holes read as shafts.
  // Studio's connectors confirm the two gearbox holes and the output shaft.
  "DC-Motor-Encorder-logo": {
    edits: [
      { change: { kind: "shaft3", count: 3 }, set: { kind: "hole_m3" } },
      { remove: { kind: "hole_m2", count: 8 } }, // screws that hold the gearbox together
      { add: { kind: "tt_shaft", position: [-47.487, 18.354, -9.266], axis: [0, -1, 0], length: 8.6, radius: 2.7 } },
      { add: { kind: "tt_shaft", position: [-47.487, -18.354, -9.266], axis: [0, 1, 0], length: 8.6, radius: 2.7 } },
    ],
  },
  "08-0036": { edits: [{ promote: { concave: false, radius: [2.65, 2.7], coverage: [150, 200], near: [17.2, 0, 0], count: 1 }, to: "tt_shaft" }] },
  "TT-TIRE_B": { edits: [{ change: { kind: "hole_pin", count: 1 }, set: { kind: "tt_bore" } }] },
  "TT-TIRE_OR": { edits: [{ promote: { concave: true, radius: [2.95, 3.05], coverage: [150, 200], count: 1 }, to: "tt_bore" }] },
  "Wheel-Frame": { edits: [{ promote: { concave: true, radius: [2.95, 3.05], coverage: [150, 200], count: 1 }, to: "tt_bore" }] },
  "MMRC-MG90S": microServo,
  mg90s: microServo,
  "MG18-150": {
    edits: [
      { promote: { concave: true, radius: [2.1, 2.2], coverage: OPEN, count: 4 }, to: "hole_m4" },
      { promote: { concave: false, radius: [2.85, 2.95], coverage: FULL, count: 1 }, to: "servo_shaft" },
    ],
  },
  "MRC-MG15-180": {
    edits: [
      { promote: { concave: true, radius: [2.2, 2.3], coverage: OPEN, count: 4 }, to: "hole_m4" },
      // The spline is modelled as partial faces (Ø5.6-6), so it is added by hand.
      { add: { kind: "servo_shaft", position: [9, 46, 0], axis: [0, -1, 0], length: 4, radius: 2.9 } },
    ],
  },
  "Servo-Horn-New": {
    edits: [
      { promote: { concave: true, radius: [2.2, 2.3], coverage: FULL, near: [0, 0, 2.8], count: 1 }, to: "servo_bore" },
      { change: { kind: "hole_m3_tapped", count: 1 }, set: { kind: "hole_m2" } }, // horn screw clearance
    ],
  },
  "13-0012": {
    edits: [
      { change: { kind: "hole_m4", radius: [2.2, 2.3], count: 1 }, set: { kind: "servo_bore" } },
      { change: { kind: "hole_m3_tapped", count: 1 }, set: { kind: "hole_m2" } },
    ],
  },
  "11-6050_New": quickConnector,
  "11-6070_New": quickConnector,
  "11-6120_New": quickConnector,
  "11-7050": {
    edits: [
      { promote: { concave: false, radius: [1.85, 1.95], coverage: FULL, count: 1 }, to: "shaft4" },
      { promote: { concave: true, radius: [1.65, 1.75], coverage: [280, 300], count: 1 }, to: "hole_m3" },
    ],
  },
  Fastener2: rivetBody,
  Fastener4: rivetBody,
  Fastener6: rivetBody,
  Fastener1: rivetPin,
  Fastener3: rivetPin,
  Fastener5: rivetPin,
  "m2-9screw": { edits: [{ promote: { concave: false, radius: [0.95, 1.05], coverage: FULL, count: 1 }, to: "shaft2" }] },
  "m2.5-7.5screw": { edits: [{ promote: { concave: false, radius: [0.95, 1.05], coverage: FULL, count: 1 }, to: "shaft2" }] },
  "HC-SR04": {
    edits: [{ promote: { concave: true, radius: [0.75, 0.85], coverage: FULL, count: 4 }, to: "hole_m2" }],
    note: "Mounting holes are modelled at Ø1.6; they line up with the M2 holes of the ultrasonic sensor bracket.",
  },
  "06-2232": { edits: [{ slotEnds: 48 }] },
  "06-2296": { edits: [{ slotEnds: 60 }] },
  "06-2424": { edits: [{ slotEnds: 84 }] },
  // Hub collars: the Ø7.8 spigot centres a gear or pulley on its Ø8 bore.
  "08-0007": { edits: [{ promote: { concave: false, radius: [3.85, 3.95], coverage: FULL, count: 1 }, to: "shaft8" }] },
  "08-0008": { edits: [{ promote: { concave: false, radius: [3.85, 3.95], coverage: FULL, count: 1 }, to: "shaft8" }] },
  "13-0010": notchedPlate([680.75, 868.57, 1268.02]),
  "Omni-caster": notchedPlate([8, 3, -3.99]),

  // False connectors.
  "2GT-20T": { edits: [{ remove: { kind: "hole_pin", count: 1 } }], note: "Ø5 bore: there is no 5 mm shaft in the catalog, so no connector." },
  MGN9: mgnRail(18, false),
  "MG-N09H": mgnRail(18, false),
  MGN12: mgnRail(15, false),
  MGN15: mgnRail(9, true),
  "MG-N15H": mgnRail(9, true),
  "ME12DC-0001": { edits: [{ remove: { kind: "bore8", count: 1 } }] }, // shallow recess in the motor face
  "MM-000-V2": {
    edits: [
      { remove: { kind: "bore6", count: 1 } }, // DC power jack
      { remove: { kind: "hole_m3", near: [-163.5, -21.4, 2.8], count: 1 } }, // under a button
      { remove: { kind: "hole_m2", count: 1 } }, // under a button
      // The circuit board is screwed to the base at the four corners.
      { remove: { kind: "hole_m3", count: 4 } },
      { remove: { kind: "hole_m4", radius: [1.9, 2.05], count: 4 } },
    ],
    note: "Connectors are the 22 M4 holes along the long edges of the base plate; the corner holes hold the circuit board.",
  },

  // Notes on parts that are otherwise fine.
  "13-0008": { note: "Studio's connectors for this wheel come from a different model; kept the four M4 holes found in the STEP." },
  "15-0001": { note: "Tool, no connectors." },

  // Left for a person.
  "2GT-172-6": noKind("Timing belt"),
  "2GT-852-6": noKind("Timing belt"),
  "25-1X480": noKind("Roller chain"),
  "25-1X480-1": noKind("Roller chain"),
  "25-1X480-2": noKind("Roller chain"),
  Tire: noKind("Tire"),
  "Omni-ball": noKind("Omni wheel roller"),
  wheel: noKind("Omni wheel roller"),
  "Matrix-IR-Sensor": { leave: true, note: "No mounting holes in the model (only thin Ø5 rings); check how it mounts." },
  "MJ5-Receiver-Assembly": { leave: true, note: "Ten Ø3.2 holes in a 4 mm row are recognized as M3 holes; check whether they are for screws." },
};

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.sqrt(dot(a, a));
const inRange = (x: number, [lo, hi]: Range) => x >= lo && x <= hi;
const NEAR = 0.15;

function connectorMatches(c: PartConnector, m: ConnectorMatch): boolean {
  return c.kind === m.kind && (!m.radius || inRange(c.radius, m.radius)) && (!m.near || len(sub(c.position, m.near)) <= NEAR);
}

function featureMatches(f: FeatureInfo, m: FeatureMatch): boolean {
  return (
    f.concave === m.concave &&
    inRange(f.radius, m.radius) &&
    (!m.coverage || inRange(f.coverageDeg, m.coverage)) &&
    (!m.near || len(sub(f.start, m.near)) <= NEAR)
  );
}

function expectCount(what: string, found: number, count: number) {
  if (found !== count) throw new Error(`${what}: expected ${count}, found ${found}`);
}

/** End of each short slot that lies on the 8 mm grid (the other end is 1.24 mm off it). */
function slotEnds(features: FeatureInfo[]): FeatureInfo[] {
  const halves = features.filter((f) => f.concave && inRange(f.radius, [2.05, 2.15]) && inRange(f.coverageDeg, [170, 190]));
  const used = new Set<number>();
  const ends: FeatureInfo[] = [];
  const onGrid = (x: number) => Math.abs(x - 8 * Math.round(x / 8)) < 0.02;
  for (let i = 0; i < halves.length; i++) {
    if (used.has(i)) continue;
    const a = halves[i]!;
    for (let j = i + 1; j < halves.length; j++) {
      const b = halves[j]!;
      if (used.has(j) || Math.abs(dot(a.axis, b.axis)) < 0.9999) continue;
      const d = sub(b.start, a.start);
      const along = dot(d, a.axis);
      const offset = sub(d, [a.axis[0] * along, a.axis[1] * along, a.axis[2] * along]);
      if (Math.abs(along) > 0.01 && Math.abs(along + b.length * dot(b.axis, a.axis)) > 0.01) continue;
      const gap = len(offset);
      if (gap < 0.5 || gap > 3) continue;
      const u: Vec3 = [offset[0] / gap, offset[1] / gap, offset[2] / gap];
      const aOn = onGrid(dot(a.start, u));
      const bOn = onGrid(dot(b.start, u));
      if (aOn === bOn) throw new Error(`slot at ${a.start.join(",")}: cannot tell which end is on the grid`);
      ends.push(aOn ? a : b);
      used.add(i).add(j);
      break;
    }
  }
  return ends;
}

function applyEdits(part: PartFile, edits: Edit[], features: FeatureInfo[]): string[] {
  const log: string[] = [];
  let connectors = [...part.connectors];
  const add = (g: Geometry) => {
    // A spigot around a bore shares its axis; only the same kind twice is a duplicate.
    const clash = connectors.find(
      (c) => c.kind === g.kind && len(sub(c.position, g.position)) <= NEAR && Math.abs(dot(c.axis, g.axis)) > 0.999,
    );
    if (clash) throw new Error(`a ${clash.kind} connector (${clash.id}) is already at ${g.position.join(",")}`);
    connectors.push({ id: `c${nextId(connectors)}`, origin: "manual", ...g });
  };
  const fromFeature = (f: FeatureInfo, kind: ConnectorKind): Geometry => ({
    kind,
    position: f.start,
    axis: f.axis,
    length: f.length,
    radius: f.radius,
  });
  for (const e of edits) {
    if ("promote" in e) {
      const found = features.filter((f) => featureMatches(f, e.promote));
      expectCount(`promote to ${e.to}`, found.length, e.promote.count);
      for (const f of found) add(fromFeature(f, e.to));
      log.push(`+${found.length} ${e.to}`);
    } else if ("add" in e) {
      add(e.add);
      log.push(`+1 ${e.add.kind}`);
    } else if ("remove" in e) {
      const found = connectors.filter((c) => connectorMatches(c, e.remove));
      expectCount(`remove ${e.remove.kind}`, found.length, e.remove.count);
      connectors = connectors.filter((c) => !found.includes(c));
      log.push(`-${found.length} ${e.remove.kind}`);
    } else if ("change" in e) {
      const found = connectors.filter((c) => connectorMatches(c, e.change));
      expectCount(`change ${e.change.kind}`, found.length, e.change.count);
      connectors = connectors.map((c) => (found.includes(c) ? { ...c, ...e.set, origin: "manual" } : c));
      log.push(`~${found.length} ${e.change.kind}${e.set.kind ? `→${e.set.kind}` : ""}`);
    } else {
      const ends = slotEnds(features);
      expectCount("slot ends", ends.length, e.slotEnds);
      for (const f of ends) add(fromFeature(f, "hole_m4"));
      log.push(`+${ends.length} hole_m4 (slot ends)`);
    }
  }
  part.connectors = connectors;
  return log;
}

async function main() {
  const catalogDir = resolve(arg("catalog", "../../../MATRIX-BOM-GENERATOR"));
  const partsDir = resolve(arg("parts", "../../public/parts"));
  const dry = process.argv.includes("--dry");
  await init({ module_or_path: readFileSync(new URL("../src/wasm/core/studiocraft_core_bg.wasm", import.meta.url)) });

  const parts = new Map<string, PartFile>();
  for (const name of readdirSync(partsDir)) {
    if (!name.endsWith(".json") || name === "index.json") continue;
    const p = JSON.parse(readFileSync(join(partsDir, name), "utf8")) as PartFile;
    parts.set(p.id, p);
  }
  const unknown = Object.keys(DECISIONS).filter((id) => !parts.has(id));
  if (unknown.length) throw new Error(`no part file for: ${unknown.join(", ")}`);

  const today = new Date().toISOString().slice(0, 10);
  const counts = { reviewed: 0, left: 0, skipped: 0, changed: 0 };
  const errors: string[] = [];
  for (const part of [...parts.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (part.review.status === "reviewed" && part.review.reviewedBy !== "claude") {
      counts.skipped++;
      continue;
    }
    const decision = DECISIONS[part.id] ?? {};
    const content = () => JSON.stringify({ c: part.connectors, r: { ...part.review, reviewedAt: undefined } });
    const before = content();
    const beforeFile = JSON.stringify(part);
    try {
      if (part.pipeline.core !== CORE_FINGERPRINT) throw new Error("converted with older rules; run parts:convert first");
      const bytes = readFileSync(join(catalogDir, "cad", part.source.file));
      if (createHash("sha256").update(bytes).digest("hex") !== part.source.sha256) {
        throw new Error("STEP file changed since conversion; run parts:convert first");
      }
      const analysis = JSON.parse(analyze_step(new Uint8Array(bytes))) as PartAnalysis;
      part.connectors = analysis.connectors.map((c, i) => ({ id: `c${i + 1}`, origin: "auto", ...c }));
      const log = applyEdits(part, decision.edits ?? [], analysis.features);
      const note = decision.note ? { note: decision.note } : {};
      const previousDate = part.review.reviewedAt;
      part.review = decision.leave ? { status: "auto", ...note } : { status: "reviewed", reviewedAt: today, reviewedBy: "claude", ...note };
      counts[decision.leave ? "left" : "reviewed"]++;
      if (log.length || decision.leave) console.log(`${part.id.padEnd(24)} ${decision.leave ? "left " : "ok   "} ${log.join(", ")}`);
      // Unchanged parts keep their review date, so re-runs leave no diff.
      if (content() === before && previousDate && part.review.status === "reviewed") part.review.reviewedAt = previousDate.slice(0, 10);
      if (JSON.stringify(part) === beforeFile) continue;
      counts.changed++;
      if (!dry) writeFileSync(join(partsDir, `${part.id}.json`), `${JSON.stringify(part, null, 2)}\n`);
    } catch (err) {
      errors.push(`${part.id}: ${(err as Error).message}`);
    }
  }
  if (!dry && !errors.length) writeFileSync(join(partsDir, "index.json"), `${JSON.stringify(buildIndex([...parts.values()]), null, 2)}\n`);
  console.log(
    `\nReviewed by Claude ${counts.reviewed}, left for a person ${counts.left}, reviewed by a person ${counts.skipped}; ` +
      `${counts.changed} part files changed${dry ? " (dry run, nothing written)" : ""}.`,
  );
  if (errors.length) {
    console.error(`\n${errors.length} failed:\n  ${errors.join("\n  ")}`);
    process.exitCode = 1;
  }
}

await main();
