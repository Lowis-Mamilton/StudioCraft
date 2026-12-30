// A small zip reader for .io files (ADR 0008). Plain entries are inflated
// with fflate; entries encrypted with the traditional PKWARE cipher
// ("ZipCrypto", which some Studio versions use with a fixed password) are
// decrypted here first, since fflate does not support encryption.

import { inflateSync } from "fflate";

export interface ZipEntry {
  name: string;
  encrypted: boolean;
  size: number;
  /** Decompresses (and decrypts) the entry. */
  read(): Uint8Array;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Entries by name, read lazily. Throws on files that are not zip archives. */
export function readZip(bytes: Uint8Array, passwords: readonly string[] = []): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => view.getUint16(o, true);
  const u32 = (o: number) => view.getUint32(o, true);

  // End of central directory: last 22 bytes plus up to 64 KiB of comment.
  let eocd = -1;
  for (let o = bytes.length - 22; o >= Math.max(0, bytes.length - 22 - 0xffff); o--) {
    if (u32(o) === EOCD) {
      eocd = o;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a zip archive");
  const count = u16(eocd + 10);
  let p = u32(eocd + 16);

  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || u32(p) !== CENTRAL) throw new Error("Damaged zip archive");
    const flags = u16(p + 8);
    const method = u16(p + 10);
    const time = u16(p + 12);
    const crc = u32(p + 16);
    const compressed = u32(p + 20);
    const size = u32(p + 24);
    const nameLen = u16(p + 28);
    const extraLen = u16(p + 30);
    const commentLen = u16(p + 32);
    const local = u32(p + 42);
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
    // Bit 11: UTF-8 names; older tools write the OEM code page, which is ASCII for our names.
    const name = new TextDecoder(flags & 0x800 ? "utf-8" : "latin1").decode(nameBytes);
    p += 46 + nameLen + extraLen + commentLen;

    const encrypted = (flags & 1) !== 0;
    entries.push({
      name,
      encrypted,
      size,
      read() {
        if (u32(local) !== LOCAL) throw new Error(`Damaged zip entry ${name}`);
        const start = local + 30 + u16(local + 26) + u16(local + 28);
        let data = bytes.subarray(start, start + compressed);
        if (encrypted) {
          if (flags & 0x40 || method === 99) throw new Error(`${name} uses AES or strong encryption, which is not supported`);
          // The last header byte checks the password: CRC high byte, or the
          // time's high byte when sizes follow in a data descriptor (bit 3).
          const check = flags & 0x8 ? time >>> 8 : crc >>> 24;
          const plain = passwords.map((pw) => zipDecrypt(data, pw, check)).find((d) => d !== null);
          if (!plain) throw new Error(`${name} is protected by an unknown password`);
          data = plain;
        }
        if (method === 0) return data.slice();
        if (method === 8) return inflateSync(data, { out: new Uint8Array(size) });
        throw new Error(`${name} uses unsupported compression method ${method}`);
      },
    });
  }
  return entries;
}

// ---- Traditional PKWARE encryption (APPNOTE 6.1) -------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

const crcByte = (crc: number, b: number) => (CRC_TABLE[(crc ^ b) & 0xff]! ^ (crc >>> 8)) >>> 0;

class ZipCryptoKeys {
  private k0 = 0x12345678;
  private k1 = 0x23456789;
  private k2 = 0x34567890;

  constructor(password: string) {
    for (const b of new TextEncoder().encode(password)) this.update(b);
  }

  update(b: number): void {
    this.k0 = crcByte(this.k0, b);
    this.k1 = (Math.imul((this.k1 + (this.k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    this.k2 = crcByte(this.k2, this.k1 >>> 24);
  }

  /** Next keystream byte. */
  stream(): number {
    const t = (this.k2 | 2) & 0xffff;
    return (Math.imul(t, t ^ 1) >>> 8) & 0xff;
  }
}

/** Decrypts one entry's data (12-byte header + payload); null if the password check fails. */
export function zipDecrypt(data: Uint8Array, password: string, check: number): Uint8Array | null {
  if (data.length < 12) return null;
  const keys = new ZipCryptoKeys(password);
  let last = 0;
  for (let i = 0; i < 12; i++) {
    last = data[i]! ^ keys.stream();
    keys.update(last);
  }
  if (last !== (check & 0xff)) return null;
  const out = new Uint8Array(data.length - 12);
  for (let i = 0; i < out.length; i++) {
    const b = data[i + 12]! ^ keys.stream();
    keys.update(b);
    out[i] = b;
  }
  return out;
}

/** Encrypts entry data the same way (used by tests to build encrypted archives). */
export function zipEncrypt(data: Uint8Array, password: string, check: number, random: Uint8Array = new Uint8Array(11)): Uint8Array {
  const keys = new ZipCryptoKeys(password);
  const header = new Uint8Array(12);
  header.set(random.subarray(0, 11));
  header[11] = check & 0xff;
  const out = new Uint8Array(12 + data.length);
  const plain = [header, data];
  let o = 0;
  for (const part of plain) {
    for (const b of part) {
      out[o++] = b ^ keys.stream();
      keys.update(b);
    }
  }
  return out;
}

/** CRC-32 of a buffer (zip's checksum). */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = crcByte(c, b);
  return (c ^ 0xffffffff) >>> 0;
}
