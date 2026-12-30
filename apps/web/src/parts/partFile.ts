// Part file format (parts/<id>.json) and the parts index (parts/index.json).
// These files are committed and served with the site; see ADR 0002.

export type Vec3 = [number, number, number];

/** Must match `ConnectorKind` in crates/core/src/recognize.rs (serde snake_case). */
export const CONNECTOR_KINDS = [
  "hole_m4",
  "hole_m3",
  "hole_m2",
  "hole_pin",
  "bore6",
  "bore_d4",
  "bore_d6",
  "shaft4",
  "shaft3",
  "shaft6",
  "shaft_d4",
  "shaft_d6",
  "hole_m3_tapped",
  "bore8",
  "shaft8",
  "shaft2",
  "tt_shaft",
  "tt_bore",
  "servo_shaft",
  "servo_bore",
] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

export const CONNECTOR_LABELS: Record<ConnectorKind, string> = {
  hole_m4: "M4 hole (Ø4.2)",
  hole_m3: "M3 hole (Ø3-3.6)",
  hole_m2: "M2 hole (Ø2)",
  hole_pin: "Pin hole (Ø4.8)",
  bore6: "6 mm bore",
  bore_d4: "4 mm D bore",
  bore_d6: "6 mm D bore",
  shaft4: "4 mm shaft / M4 screw",
  shaft3: "3 mm shaft / M3 screw",
  shaft6: "6 mm shaft",
  shaft_d4: "4 mm D shaft",
  shaft_d6: "6 mm D shaft",
  hole_m3_tapped: "M3 threaded hole",
  bore8: "8 mm bore",
  shaft8: "8 mm spigot",
  shaft2: "M2 screw",
  tt_shaft: "TT motor shaft",
  tt_bore: "TT shaft bore",
  servo_shaft: "Servo spline",
  servo_bore: "Servo horn spline hole",
};

/** As produced by the Rust core (`analyze_step`). */
export interface RecognizedConnector {
  kind: ConnectorKind;
  position: Vec3;
  axis: Vec3;
  length: number;
  radius: number;
}

export interface FeatureInfo {
  concave: boolean;
  radius: number;
  start: Vec3;
  axis: Vec3;
  length: number;
  coverageDeg: number;
  kind: ConnectorKind | null;
  internal: boolean;
}

export interface PartAnalysis {
  solids: number;
  boundsMin: Vec3;
  boundsMax: Vec3;
  connectors: RecognizedConnector[];
  features: FeatureInfo[];
}

export interface PartConnector extends RecognizedConnector {
  /** Stable within the part: "c1", "c2", … */
  id: string;
  /** "auto": found by the rules; "manual": added or changed by a reviewer. */
  origin: "auto" | "manual";
}

export type ReviewStatus = "auto" | "reviewed";
/** Who marked a part reviewed: a person in the parts admin, or Claude (tools/review-parts.ts). */
export type Reviewer = "person" | "claude";

export interface Review {
  status: ReviewStatus;
  reviewedAt?: string;
  reviewedBy?: Reviewer;
  note?: string;
}

/**
 * What people changed about a part in the parts admin, on top of the STEP file
 * and the store catalog (ADR 0015). Kept when the part is converted again.
 */
export interface PartEdits {
  /** Name shown for a part the store does not list. */
  name?: string;
  /** Store category for a part without a store product. */
  category?: string;
  /** Colours to use instead of the STEP's: "#rrggbb" (everywhere) or "#rrggbb/<body>" to the new "#rrggbb". */
  paint?: Record<string, string>;
}

/**
 * The painted colour of a mesh material ("#rrggbb" or "#rrggbb/<body>", see
 * convert.ts): paint for the body, else for its colour; null keeps the STEP's.
 */
export function paintOf(material: string, paint: Record<string, string> | undefined): string | null {
  return paint?.[material] ?? paint?.[material.split("/")[0]!] ?? null;
}

export interface PartFile {
  formatVersion: 1;
  /** File-safe id derived from the STEP file name, e.g. "07-0008-L". */
  id: string;
  /** Catalog code for BOM and cart; null for STEP files no product points at. */
  productCode: string | null;
  name: string;
  units: "mm";
  source: { file: string; sha256: string; bytes: number };
  bounds: { min: Vec3; max: Vec3 };
  solids: number;
  mesh: { glb: string; lod: string; triangles: number; lodTriangles: number; colors: string[] };
  connectors: PartConnector[];
  edits?: PartEdits;
  review: Review;
  /** Core version that recognized the connectors. */
  recognizer: string;
  /** What produced the files; decides what a re-conversion has to redo. */
  pipeline: Pipeline;
}

/** Fingerprint of the WASM core (connectors) and MESH_VERSION (GLB files). */
export interface Pipeline {
  core: string;
  mesh: number;
}

/**
 * What converting a STEP file has to do, given the existing part file:
 * - "full": new part, changed STEP, or meshes from an older MESH_VERSION;
 * - "connectors": only the core changed, so keep the meshes and re-recognize
 *   (milliseconds instead of seconds to minutes in OpenCascade);
 * - "skip": everything is up to date.
 */
export function planConversion(previous: PartFile | undefined, sha256: string, current: Pipeline): "full" | "connectors" | "skip" {
  if (!previous?.pipeline || previous.source.sha256 !== sha256 || previous.pipeline.mesh !== current.mesh) return "full";
  return previous.pipeline.core === current.core ? "skip" : "connectors";
}

export interface PartIndexEntry {
  id: string;
  productCode: string | null;
  name: string;
  status: ReviewStatus;
  reviewedBy?: Reviewer;
  connectors: number;
  triangles: number;
  glb: string;
  lod: string;
  bounds: { min: Vec3; max: Vec3 };
  /** From PartEdits. */
  category?: string;
  paint?: Record<string, string>;
}

export interface PartIndex {
  formatVersion: 1;
  parts: PartIndexEntry[];
}

/** "07-0008 L.STEP" -> "07-0008-L", "13-0009(Wide Wheel).step" -> "13-0009-Wide-Wheel". */
export function partIdFromFile(file: string): string {
  return file
    .replace(/\.(step|stp)$/i, "")
    .trim()
    .replace(/[()]/g, " ")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-");
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface FreshPart {
  id: string;
  productCode: string | null;
  name: string;
  source: PartFile["source"];
  analysis: PartAnalysis;
  mesh: PartFile["mesh"];
  /** Extents of the triangulated mesh (the B-rep bounds only see edges). */
  meshBounds: { min: Vec3; max: Vec3 };
  recognizer: string;
  pipeline: Pipeline;
}

/** Mesh bounds may exceed the B-rep's edge-based bounds by bulging faces, never the reverse. */
export const ALIGN_TOL_MM = 0.5;
/** A B-rep box much smaller than the mesh box means a wrong unit or missing bodies. */
export const MIN_EXTENT_RATIO = 0.7;

/**
 * Why the recognized connectors may not sit on the mesh, or null if they line up:
 * the B-rep points the connectors come from must lie inside the mesh box, and
 * span most of it.
 */
export function alignmentIssue(analysis: PartAnalysis, mesh: { min: Vec3; max: Vec3 }): string | null {
  if (analysis.solids === 0) return "No solid or surface body found in the STEP B-rep, so no connectors were recognized.";
  let outside = 0;
  for (let k = 0; k < 3; k++) {
    outside = Math.max(outside, mesh.min[k]! - analysis.boundsMin[k]!, analysis.boundsMax[k]! - mesh.max[k]!);
  }
  const diag = (min: Vec3, max: Vec3) => Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const ratio = diag(analysis.boundsMin, analysis.boundsMax) / Math.max(diag(mesh.min, mesh.max), 1e-9);
  if (outside > ALIGN_TOL_MM) return `Connector geometry extends ${outside.toFixed(2)} mm outside the mesh: check unit and assembly placement.`;
  if (ratio < MIN_EXTENT_RATIO) return `Connector geometry spans only ${(ratio * 100).toFixed(0)}% of the mesh: check unit and missing bodies.`;
  return null;
}

function numberConnectors(connectors: RecognizedConnector[], origin: PartConnector["origin"], firstId: number): PartConnector[] {
  return connectors.map((c, i) => ({ id: `c${firstId + i}`, origin, ...c }));
}

export function nextId(connectors: PartConnector[]): number {
  return connectors.reduce((max, c) => Math.max(max, Number(c.id.slice(1)) || 0), 0) + 1;
}

/**
 * The part file for a fresh conversion, keeping review work from `previous`:
 * a reviewed part whose STEP is unchanged keeps its connectors and review;
 * otherwise connectors are re-recognized and manual ones are carried over
 * (flagged for another look if the STEP changed).
 */
export function mergePartFile(previous: PartFile | undefined, fresh: FreshPart): PartFile {
  const base: Omit<PartFile, "connectors" | "review"> = {
    formatVersion: 1,
    id: fresh.id,
    productCode: fresh.productCode,
    name: fresh.name,
    units: "mm",
    source: fresh.source,
    bounds: fresh.meshBounds,
    solids: fresh.analysis.solids,
    mesh: fresh.mesh,
    recognizer: fresh.recognizer,
    pipeline: fresh.pipeline,
    ...(previous?.edits ? { edits: previous.edits } : {}),
  };
  const sameStep = previous?.source.sha256 === fresh.source.sha256;
  if (previous && sameStep && previous.review.status === "reviewed") {
    return { ...base, connectors: previous.connectors, review: previous.review };
  }
  const issue = alignmentIssue(fresh.analysis, fresh.meshBounds);
  const auto = numberConnectors(fresh.analysis.connectors, "auto", 1);
  const manual = (previous?.connectors ?? []).filter((c) => c.origin !== "auto");
  let id = nextId(auto);
  const carried = manual.map((c) => ({ ...c, id: `c${id++}` }));
  const notes = [
    ...(previous && !sameStep && previous.review.status === "reviewed" ? ["STEP file changed since the last review."] : []),
    ...(issue ? [issue] : []),
  ];
  const review: PartFile["review"] = notes.length ? { status: "auto", note: notes.join(" ") } : { status: "auto" };
  return { ...base, connectors: [...auto, ...carried], review };
}

export function indexEntry(part: PartFile): PartIndexEntry {
  return {
    id: part.id,
    productCode: part.productCode,
    name: part.edits?.name ?? part.name,
    status: part.review.status,
    ...(part.review.reviewedBy ? { reviewedBy: part.review.reviewedBy } : {}),
    connectors: part.connectors.length,
    triangles: part.mesh.triangles,
    glb: part.mesh.glb,
    lod: part.mesh.lod,
    bounds: part.bounds,
    ...(part.edits?.category ? { category: part.edits.category } : {}),
    ...(part.edits?.paint ? { paint: part.edits.paint } : {}),
  };
}

/** Index with entries sorted by id, so regenerating it gives a stable diff. */
export function buildIndex(parts: PartFile[]): PartIndex {
  return { formatVersion: 1, parts: parts.map(indexEntry).sort((a, b) => a.id.localeCompare(b.id)) };
}
