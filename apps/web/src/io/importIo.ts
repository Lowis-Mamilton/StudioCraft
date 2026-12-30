// Imports a model made in the Studio 2.0 desktop app (an .io file, ADR 0008)
// as a StudioCraft model.
//
// An .io file is a zip with the model as LDraw text (model.ldr; model2.ldr
// also embeds every part's mesh), the custom parts it uses (CustomParts/*.dat)
// and a thumbnail. Some Studio versions encrypt it with a fixed password.
// Parts are mapped to ours through public/io/studio-frames.json, which also
// holds each part's frame correction; submodels ("0 FILE" blocks referenced
// by type-1 lines) become StudioCraft submodels.

import { strFromU8 } from "fflate";
import * as THREE from "three";
import { type Assembly, cleanMat, emptyModel, type Item, MAIN, type Model, uid } from "../editor/model";
import { adaptFrame, ldrawToScene, looseName, looseStudioName, partMatrix, sameDat, type StudioFrame, type StudioFrames, studioKey, type Vec3 } from "./frames";
import { type DatSignature, datSignature, datTriangles, type LdrawFile, ldrawKey, MM_PER_LDU, parseLdraw } from "./ldraw";
import { readZip, type ZipEntry } from "./zip";

/** The password Studio uses for encrypted .io files. */
export const IO_PASSWORD = "soho0909";

export interface IoPart {
  id: string;
  productCode: string | null;
  /** Mesh bounds (STEP mm); used to place parts the frame table does not know. */
  bounds?: { min: Vec3; max: Vec3 };
}

export interface ImportOptions {
  /** The frame table; fetched from io/studio-frames.json next to the page when omitted. */
  frames?: StudioFrames;
  /** Model name; defaults to the name stored in the file. */
  name?: string;
}

export interface ImportResult {
  model: Model;
  /** Problems worth telling the user, one line each (English, for the UI). */
  warnings: string[];
}

/** Where the frame table is published, next to the page. */
export const framesUrl = () => new URL("io/studio-frames.json", document.baseURI).href;

export async function loadStudioFrames(url = framesUrl()): Promise<StudioFrames> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`studio-frames.json: HTTP ${res.status}`);
  return (await res.json()) as StudioFrames;
}

/** Reads an .io file (or plain .ldr / .mpd text) into a StudioCraft model. */
export async function importIo(bytes: Uint8Array, parts: readonly IoPart[], options: ImportOptions = {}): Promise<ImportResult> {
  const frames = options.frames ?? (await loadStudioFrames());
  const { text, embedded } = openIo(bytes);
  return buildModel(text, embedded, parts, frames, options.name);
}

/** The model text and the part meshes embedded in the file. */
function openIo(bytes: Uint8Array): { text: string; embedded: Map<string, ZipEntry> } {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) {
    const text = strFromU8(bytes);
    if (!/^\s*[0-5]\s/m.test(text)) throw new Error("Not an .io file");
    return { text, embedded: new Map() };
  }
  const entries = readZip(bytes, [IO_PASSWORD]);
  const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e]));
  const model =
    byName.get("model.ldr") ?? byName.get("model2.ldr") ?? entries.find((e) => /\.(ldr|mpd)$/i.test(e.name) && !e.name.includes("/"));
  if (!model) throw new Error("This .io file has no model in it");
  const embedded = new Map<string, ZipEntry>();
  for (const e of entries) {
    const m = /^CustomParts\/([^/]+\.dat)$/i.exec(e.name);
    if (m) embedded.set(studioKey(m[1]!), e);
  }
  return { text: strFromU8(model.read()), embedded };
}

type Resolved =
  | { kind: "part"; part: string; product: string | null; frame: Pick<StudioFrame, "rotation" | "translation">; piece: boolean; center: Vec3 }
  | { kind: "submodel"; file: LdrawFile }
  | { kind: "unknown" };

/** Counts per message key, reported once each. */
class Warnings {
  private counts = new Map<string, { n: number; text: (n: number) => string }>();
  add(key: string, text: (n: number) => string) {
    const w = this.counts.get(key);
    if (w) w.n++;
    else this.counts.set(key, { n: 1, text });
  }
  list(): string[] {
    return [...this.counts.values()].map((w) => w.text(w.n));
  }
}

const times = (n: number) => (n > 1 ? `${n} × ` : "");

function buildModel(text: string, embedded: Map<string, ZipEntry>, parts: readonly IoPart[], frames: StudioFrames, name?: string): ImportResult {
  const doc = parseLdraw(text);
  const warnings = new Warnings();
  const byId = new Map(parts.map((p) => [p.id, p]));
  const byLoose = new Map<string, IoPart[]>();
  for (const p of parts) {
    for (const key of new Set([looseName(p.id), p.productCode ? looseName(p.productCode) : ""])) {
      if (!key) continue;
      if (!byLoose.has(key)) byLoose.set(key, []);
      byLoose.get(key)!.push(p);
    }
  }

  const signatures = new Map<string, DatSignature | null>();
  const embeddedSignature = (key: string): DatSignature | null => {
    if (!signatures.has(key)) {
      const entry = embedded.get(key);
      let sig: DatSignature | null = null;
      try {
        sig = entry ? datSignature(datTriangles(strFromU8(entry.read()))) : null;
      } catch {
        sig = null;
      }
      signatures.set(key, sig);
    }
    return signatures.get(key) ?? null;
  };

  const sameMesh = (key: string): StudioFrame | undefined => {
    const sig = embedded.has(key) ? embeddedSignature(key) : null;
    if (!sig) return undefined;
    const close = (a: number[], b: number[]) => a.every((v, k) => Math.abs(v - b[k]!) < 0.01);
    return Object.values(frames.frames).find((f) => sameDat(f.dat, sig) && close(f.dat.centroid, sig.centroid));
  };

  const resolved = new Map<string, Resolved>();
  const resolve = (file: string): Resolved => {
    const lkey = ldrawKey(file);
    const cached = resolved.get(lkey);
    if (cached) return cached;
    let r: Resolved = { kind: "unknown" };
    const block = doc.files.get(lkey);
    const key = studioKey(file);
    // A Studio part under its own name, or a renamed copy of one (users save
    // custom copies such as "t_10tracer.dat"): same embedded mesh, same frame.
    const entry = frames.frames[key] ?? sameMesh(key);
    if (block && block.refs.length > 0) {
      r = { kind: "submodel", file: block };
    } else if (entry && byId.has(entry.part)) {
      const part = byId.get(entry.part)!;
      let frame: Pick<StudioFrame, "rotation" | "translation"> = entry;
      const sig = embeddedSignature(key);
      if (sig && !sameDat(entry.dat, sig)) {
        // The file carries another version of the Studio part than the one measured.
        const adapted = adaptFrame(entry, sig);
        if (adapted) frame = adapted;
        else warnings.add(`version:${key}`, () => `${file}: this version of the part is not known; its position may be off`);
      }
      r = { kind: "part", part: part.id, product: part.productCode, frame, piece: !!entry.piece, center: entry.center };
    } else {
      // Not in the table: match the name, place by bounds centres.
      const candidates = byLoose.get(looseStudioName(file)) ?? [];
      const exact = candidates.filter((p) => looseName(p.id) === looseStudioName(file));
      const part = exact.length === 1 ? exact[0] : candidates.length === 1 ? candidates[0] : undefined;
      if (part) {
        const sig = embeddedSignature(key);
        const center: Vec3 = part.bounds ? ([0, 1, 2].map((k) => (part.bounds!.min[k]! + part.bounds!.max[k]!) / 2) as Vec3) : [0, 0, 0];
        const datCenter: Vec3 = sig ? ([0, 1, 2].map((k) => ((sig.min[k]! + sig.max[k]!) / 2) * MM_PER_LDU) as Vec3) : [0, 0, 0];
        // Studio parts are usually the STEP flipped to -Y up (C), so start from that.
        const rotation = [1, 0, 0, 0, -1, 0, 0, 0, -1];
        const translation: Vec3 = [datCenter[0] - center[0], datCenter[1] + center[1], datCenter[2] + center[2]];
        r = { kind: "part", part: part.id, product: part.productCode, frame: { rotation, translation }, piece: false, center };
        warnings.add(`approx:${key}`, () => `${file}: no Studio frame data for ${part.id}; its position may be off`);
      }
    }
    resolved.set(lkey, r);
    return r;
  };

  const submodels: Assembly[] = [];
  const submodelIds = new Map<LdrawFile, string | null>();

  const buildItems = (file: LdrawFile, stack: LdrawFile[]): Item[] => {
    const items: Item[] = [];
    const pieces: { item: Item; part: string; at: THREE.Vector3 }[] = [];
    for (const ref of file.refs) {
      const r = resolve(ref.file);
      if (r.kind === "unknown") {
        warnings.add(`unknown:${ldrawKey(ref.file)}`, (n) => `Skipped ${times(n)}${ref.file}: no matching StudioCraft part`);
        continue;
      }
      if (r.kind === "submodel") {
        if (stack.includes(r.file)) {
          warnings.add(`cycle:${ldrawKey(ref.file)}`, () => `Skipped ${ref.file}: the submodel contains itself`);
          continue;
        }
        const id = submodelId(r.file, [...stack, r.file]);
        if (!id) continue; // empty submodel: its parts were all skipped
        const matrix = ldrawToScene(ref.values);
        if (!matrix) {
          warnings.add(`mirror:${ldrawKey(ref.file)}`, (n) => `Skipped ${times(n)}${ref.file}: mirrored copies cannot be imported`);
          continue;
        }
        items.push({ id: uid("i"), type: "submodel", submodel: id, matrix: cleanMat(matrix), ...(ref.hidden ? { hidden: true } : {}) });
        continue;
      }
      const matrix = partMatrix(ref.values, r.frame);
      if (!matrix) {
        warnings.add(`mirror:${ldrawKey(ref.file)}`, (n) => `Skipped ${times(n)}${ref.file}: mirrored copies cannot be imported`);
        continue;
      }
      const item: Item = { id: uid("i"), type: "part", part: r.part, product: r.product, matrix: cleanMat(matrix), ...(ref.hidden ? { hidden: true } : {}) };
      if (r.piece) {
        // Rim and tyre of one wheel: both map to the same part at the same place.
        const at = new THREE.Vector3(...r.center).applyMatrix4(matrix);
        if (pieces.some((p) => p.part === r.part && p.at.distanceTo(at) < 2)) continue;
        pieces.push({ item, part: r.part, at });
      }
      items.push(item);
    }
    return items;
  };

  const submodelId = (file: LdrawFile, stack: LdrawFile[]): string | null => {
    if (submodelIds.has(file)) return submodelIds.get(file)!;
    submodelIds.set(file, null); // guards against cycles while building
    const items = buildItems(file, stack);
    if (!items.length) return null;
    const id = uid("s");
    submodels.push({ id, name: displayName(file.name) || `Submodel ${submodels.length + 1}`, items, groups: [] });
    submodelIds.set(file, id);
    return id;
  };

  const mainItems = buildItems(doc.main, [doc.main]);
  const model = emptyModel(name ?? (doc.main.title || displayName(doc.main.name) || "Untitled"));
  const main: Assembly = { ...model.main, id: MAIN, items: mainItems };
  if (!mainItems.length) warnings.add("empty", () => "The .io file has no StudioCraft parts in it");
  return { model: { ...model, main, submodels }, warnings: warnings.list() };
}

/** "SubModel Group 1.ldr" → "SubModel Group 1". */
const displayName = (file: string) => file.replace(/\.(ldr|mpd|io|dat)$/i, "").trim();
