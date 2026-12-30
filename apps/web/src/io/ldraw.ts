// LDraw text as Studio writes it inside .io files (ADR 0008): a model file,
// optionally multi-part ("0 FILE <name>" … "0 NOFILE" blocks, one per
// submodel, and in model2.ldr also one per embedded part), and part .dat
// files made of triangles and quads. LDraw units (LDU) are 0.4 mm; -Y is up.

/** A type-1 line: another file placed with a transform. */
export interface LdrawRef {
  /** Referenced file name as written (case-insensitive in LDraw). */
  file: string;
  /** x y z a b c d e f g h i: translation (LDU) and the 3×3 matrix, row by row. */
  values: number[];
  /** Hidden in the editor ("0 MLCAD HIDE 1 …"). */
  hidden: boolean;
  /** Line number (1-based) for messages. */
  line: number;
}

export interface LdrawFile {
  name: string;
  /** "0 Name:" meta value, if any. */
  title: string | null;
  refs: LdrawRef[];
  /** Number of geometry lines (types 2–5): files with only geometry are parts. */
  geometry: number;
}

export interface LdrawDocument {
  /** The first file: the model itself. */
  main: LdrawFile;
  /** Every file block by lower-case name (MPD); empty for a single-file model. */
  files: Map<string, LdrawFile>;
}

export const MM_PER_LDU = 0.4;

/** Lower-case name with forward slashes: how LDraw references are matched. */
export const ldrawKey = (name: string) => name.trim().replace(/\\/g, "/").toLowerCase();

/** Parses a model file, single-file or MPD. */
export function parseLdraw(text: string): LdrawDocument {
  const files = new Map<string, LdrawFile>();
  const blank = (name: string): LdrawFile => ({ name, title: null, refs: [], geometry: 0 });
  // Lines before the first "0 FILE" (all of them in a single-file model).
  const implicit = blank("");
  let main: LdrawFile | null = null;
  let current = implicit;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    let line = lines[n]!.trim();
    if (!line) continue;
    if (line.startsWith("0 ")) {
      const meta = line.slice(2).trim();
      const file = /^FILE\s+(.+)$/i.exec(meta);
      if (file) {
        current = blank(file[1]!.trim());
        const key = ldrawKey(current.name);
        if (!files.has(key)) files.set(key, current);
        main ??= implicit.refs.length || implicit.geometry ? implicit : current;
        continue;
      }
      const name = /^Name:\s*(.*)$/i.exec(meta);
      if (name && current.title === null) current.title = name[1]!.trim() || null;
      const hide = /^MLCAD\s+HIDE\s+(1\s.*)$/i.exec(meta);
      if (!hide) continue;
      line = hide[1]!;
      const ref = parseRef(line, n + 1, true);
      if (ref) current.refs.push(ref);
      continue;
    }
    const type = line.charCodeAt(0) - 48;
    if (type === 1 && line[1] === " ") {
      const ref = parseRef(line, n + 1, false);
      if (ref) current.refs.push(ref);
    } else if (type >= 2 && type <= 5 && line[1] === " ") {
      current.geometry++;
    }
  }
  return { main: main ?? implicit, files };
}

function parseRef(line: string, lineNo: number, hidden: boolean): LdrawRef | null {
  // "1 <colour> x y z a b c d e f g h i <file>": the file name is the rest of
  // the line and may contain spaces ("SubModel Group 1").
  const m = /^1\s+\S+((?:\s+\S+){12})\s+(.+)$/.exec(line);
  if (!m) return null;
  const values = m[1]!.trim().split(/\s+/).map(Number);
  if (values.length !== 12 || values.some((v) => !Number.isFinite(v))) return null;
  return { file: m[2]!.trim(), values, hidden, line: lineNo };
}

/** Triangles of a part .dat (quads split in two), vertices in LDU: 9 numbers per triangle. */
export function datTriangles(text: string): Float64Array {
  const out: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const type = line.charCodeAt(0) - 48;
    if ((type !== 3 && type !== 4) || line[1] !== " ") continue;
    const t = line.split(/\s+/);
    const v = (k: number) => [Number(t[2 + 3 * k]), Number(t[3 + 3 * k]), Number(t[4 + 3 * k])];
    const a = v(0);
    const b = v(1);
    const c = v(2);
    if (![...a, ...b, ...c].every(Number.isFinite)) continue;
    out.push(...a, ...b, ...c);
    if (type === 4) {
      const d = v(3);
      if (d.every(Number.isFinite)) out.push(...a, ...c, ...d);
    }
  }
  return new Float64Array(out);
}

export interface DatSignature {
  /** Vertex bounds, LDU. */
  min: [number, number, number];
  max: [number, number, number];
  /** Area-weighted centroid of the surface, LDU. */
  centroid: [number, number, number];
}

/**
 * Bounds and surface centroid of a part's triangles: enough to tell whether a
 * .dat embedded in an .io file is the version the frame table was made from,
 * and if not, how it is turned relative to it.
 */
export function datSignature(triangles: Float64Array): DatSignature | null {
  if (triangles.length < 9) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let area = 0;
  for (let i = 0; i < triangles.length; i += 9) {
    for (let k = 0; k < 9; k++) {
      const v = triangles[i + k]!;
      const axis = k % 3;
      if (v < min[axis]!) min[axis] = v;
      if (v > max[axis]!) max[axis] = v;
    }
    const ux = triangles[i + 3]! - triangles[i]!;
    const uy = triangles[i + 4]! - triangles[i + 1]!;
    const uz = triangles[i + 5]! - triangles[i + 2]!;
    const vx = triangles[i + 6]! - triangles[i]!;
    const vy = triangles[i + 7]! - triangles[i + 1]!;
    const vz = triangles[i + 8]! - triangles[i + 2]!;
    const a = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    area += a;
    sx += (a * (triangles[i]! + triangles[i + 3]! + triangles[i + 6]!)) / 3;
    sy += (a * (triangles[i + 1]! + triangles[i + 4]! + triangles[i + 7]!)) / 3;
    sz += (a * (triangles[i + 2]! + triangles[i + 5]! + triangles[i + 8]!)) / 3;
  }
  if (!(area > 0)) return null;
  return { min, max, centroid: [sx / area, sy / area, sz / area] };
}
