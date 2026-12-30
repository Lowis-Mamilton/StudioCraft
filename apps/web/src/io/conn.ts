// Studio `.conn` connectivity records: a TypeScript port of the decoder in
// crates/core/src/conn.rs (layout documented there). Used to check the Studio
// part frames against Studio's own connectors (tools/studio-frames.ts, tests).

export const CONN_RECORD_SIZE = 60;

export interface ConnRecord {
  kind: number;
  /** Position in the Studio part frame, LDU. */
  position: [number, number, number];
  /** Connector axis: the Y column of the record's rotation. */
  axis: [number, number, number];
}

export function decodeConn(bytes: Uint8Array): ConnRecord[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const f = (o: number) => view.getFloat32(o, true);
  const out: ConnRecord[] = [];
  for (let o = 0; o + CONN_RECORD_SIZE <= bytes.length; o += CONN_RECORD_SIZE) {
    // Nine rotation floats column by column from byte 4; the Y column is bytes 16..27.
    const axis: [number, number, number] = [f(o + 16), f(o + 20), f(o + 24)];
    const len = Math.hypot(...axis);
    out.push({
      kind: view.getUint16(o + 2, true),
      position: [f(o + 40), f(o + 44), f(o + 48)],
      axis: len > 0 ? [axis[0] / len, axis[1] / len, axis[2] / len] : [0, 0, 0],
    });
  }
  return out;
}

/** Hole and shaft axes (types 10 and 11, which Studio writes in pairs), duplicates merged. */
export function connAxes(records: ConnRecord[]): ConnRecord[] {
  const out: ConnRecord[] = [];
  for (const r of records) {
    if (r.kind !== 10 && r.kind !== 11) continue;
    if (!r.position.every(Number.isFinite) || r.axis.every((v) => v === 0)) continue;
    const dup = out.some((o) => {
      const d = Math.hypot(o.position[0] - r.position[0], o.position[1] - r.position[1], o.position[2] - r.position[2]);
      const cross = Math.hypot(
        o.axis[1] * r.axis[2] - o.axis[2] * r.axis[1],
        o.axis[2] * r.axis[0] - o.axis[0] * r.axis[2],
        o.axis[0] * r.axis[1] - o.axis[1] * r.axis[0],
      );
      return d < 0.01 && cross < 0.05;
    });
    if (!dup) out.push(r);
  }
  return out;
}
