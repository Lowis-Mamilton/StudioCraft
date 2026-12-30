// Saving and opening models: the .scft file (zip with model.json and
// thumbnail.png, ADR 0004) and the automatic browser save in IndexedDB.

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { emptyModel, MAIN, type Model } from "./model";

export const EXTENSION = ".scft";

/** Checks and upgrades a parsed model.json. */
export function parseModel(json: unknown): Model {
  const m = json as Partial<Model> | null;
  if (!m || typeof m !== "object" || m.app !== "StudioCraft") throw new Error("Not a StudioCraft model");
  if (m.formatVersion !== 1) throw new Error(`Unsupported model format ${String(m.formatVersion)}; update StudioCraft`);
  if (!m.main || !Array.isArray(m.main.items)) throw new Error("The model has no main assembly");
  return {
    ...emptyModel(m.name ?? "Untitled"),
    ...m,
    main: { ...m.main, id: MAIN, groups: m.main.groups ?? [] },
    submodels: (m.submodels ?? []).map((s) => ({ ...s, groups: s.groups ?? [] })),
  } as Model;
}

export function encodeScft(model: Model, thumbnail?: Uint8Array | null): Uint8Array {
  const files: Record<string, Uint8Array> = { "model.json": strToU8(JSON.stringify(model, null, 1)) };
  if (thumbnail) files["thumbnail.png"] = thumbnail;
  return zipSync(files, { level: 6 });
}

export function decodeScft(bytes: Uint8Array): Model {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => f.name === "model.json" });
  } catch {
    throw new Error("The file is not a StudioCraft model (.scft)");
  }
  const json = files["model.json"];
  if (!json) throw new Error("The file has no model.json");
  return parseModel(JSON.parse(strFromU8(json)));
}

export const fileNameFor = (model: Model) => `${(model.name || "model").replace(/[\\/:*?"<>|]+/g, "-").trim() || "model"}${EXTENSION}`;

// ---- Saving to and opening from files ------------------------------------

interface FileHandleLike {
  name: string;
  createWritable(): Promise<{ write(data: Blob | BufferSource): Promise<void>; close(): Promise<void> }>;
  getFile(): Promise<File>;
}
type PickerWindow = Window & {
  showSaveFilePicker?: (o: unknown) => Promise<FileHandleLike>;
  showOpenFilePicker?: (o: unknown) => Promise<FileHandleLike[]>;
};

const pickerTypes = [{ description: "StudioCraft model", accept: { "application/octet-stream": [EXTENSION] } }];
let currentHandle: FileHandleLike | null = null;

/**
 * Writes the model. With the File System Access API, saving again overwrites
 * the file that was opened or first saved; otherwise it downloads a copy.
 * Returns the file name, or null if the user cancelled.
 */
export async function saveToFile(bytes: Uint8Array, suggested: string, saveAs = false): Promise<string | null> {
  const w = window as PickerWindow;
  if (w.showSaveFilePicker) {
    try {
      if (!currentHandle || saveAs) currentHandle = await w.showSaveFilePicker({ suggestedName: suggested, types: pickerTypes });
      const out = await currentHandle.createWritable();
      await out.write(new Uint8Array(bytes));
      await out.close();
      return currentHandle.name;
    } catch (e) {
      if ((e as Error).name === "AbortError") return null;
      throw e;
    }
  }
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = suggested;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return suggested;
}

/** Lets the user pick a .scft file. Null when cancelled. */
export async function openFromFile(): Promise<{ model: Model; name: string } | null> {
  const w = window as PickerWindow;
  if (w.showOpenFilePicker) {
    try {
      const [handle] = await w.showOpenFilePicker({ types: pickerTypes, multiple: false });
      if (!handle) return null;
      const file = await handle.getFile();
      const model = decodeScft(new Uint8Array(await file.arrayBuffer()));
      currentHandle = handle;
      return { model, name: file.name };
    } catch (e) {
      if ((e as Error).name === "AbortError") return null;
      throw e;
    }
  }
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = EXTENSION;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
  if (!file) return null;
  currentHandle = null;
  return { model: decodeScft(new Uint8Array(await file.arrayBuffer())), name: file.name };
}

/** Opens a file this app was started with; saving writes back to it. */
export async function openHandle(handle: unknown): Promise<{ model: Model; name: string }> {
  const file = await (handle as FileHandleLike).getFile();
  const model = decodeScft(new Uint8Array(await file.arrayBuffer()));
  currentHandle = handle as FileHandleLike;
  return { model, name: file.name };
}

/** Opens a file the user dropped or picked through an <input>. */
export async function openFile(file: File): Promise<Model> {
  currentHandle = null;
  return decodeScft(new Uint8Array(await file.arrayBuffer()));
}

export function forgetFileHandle() {
  currentHandle = null;
}

// ---- Automatic browser save ------------------------------------------------

const DB = "studiocraft";
const STORE = "autosave";

// One connection kept open: a save made while the page is being left must be
// issued synchronously, with no time to open the database first.
let conn: IDBDatabase | null = null;
let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (conn) return Promise.resolve(conn);
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const d = req.result;
      const drop = () => {
        conn = null;
        opening = null;
      };
      d.onversionchange = () => {
        d.close();
        drop();
      };
      d.onclose = drop;
      conn = d;
      resolve(d);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

export interface Autosave {
  model: Model;
  fileName: string | null;
  dirty: boolean;
  savedAt: string;
}

export function writeAutosave(data: Autosave): Promise<void> {
  const put = (d: IDBDatabase) =>
    new Promise<void>((resolve, reject) => {
      const tx = d.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(data, "current");
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      tx.commit?.();
    });
  // Synchronous when the connection is open (always, after the startup read).
  return conn ? put(conn) : db().then(put);
}

export async function readAutosave(): Promise<Autosave | null> {
  try {
    const d = await db();
    const value = await new Promise<Autosave | undefined>((resolve, reject) => {
      const req = d.transaction(STORE).objectStore(STORE).get("current");
      req.onsuccess = () => resolve(req.result as Autosave | undefined);
      req.onerror = () => reject(req.error);
    });
    if (!value) return null;
    return { ...value, model: parseModel(value.model) };
  } catch (e) {
    console.warn("Autosave could not be read", e);
    return null;
  }
}
