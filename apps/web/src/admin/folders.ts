// Folder access for the parts admin: the StudioCraft project folder (where
// part files are written) and the MATRIX catalog folder (MATRIX-BOM-GENERATOR:
// products.json, categories.json, cad/). Handles are remembered in IndexedDB
// so a reload reconnects without re-picking, as in the catalog's own admin.

export type FolderRole = "project" | "catalog";

const DB = "studiocraft-admin";
const STORE = "handles";

function idb<T>(mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const req = action(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => {
        resolve(req.result);
        db.close();
      };
      req.onerror = () => {
        reject(req.error);
        db.close();
      };
    };
  });
}

export const rememberFolder = (role: FolderRole, handle: FileSystemDirectoryHandle) =>
  idb("readwrite", (s) => s.put(handle, role)).then(() => undefined);

export const recallFolder = (role: FolderRole) =>
  idb<FileSystemDirectoryHandle | undefined>("readonly", (s) => s.get(role) as IDBRequest<FileSystemDirectoryHandle | undefined>);

export const fileSystemAccessSupported = () => typeof window.showDirectoryPicker === "function";

/** Checks the folder is the right one; throws a message for the user if not. */
export async function validateFolder(role: FolderRole, dir: FileSystemDirectoryHandle): Promise<void> {
  const has = async (name: string, kind: "file" | "directory") => {
    try {
      if (kind === "file") await dir.getFileHandle(name);
      else await dir.getDirectoryHandle(name);
      return true;
    } catch {
      return false;
    }
  };
  if (role === "catalog") {
    if (!(await has("products.json", "file")) || !(await has("cad", "directory"))) {
      throw new Error(`"${dir.name}" has no products.json and cad/ — pick the MATRIX-BOM-GENERATOR folder.`);
    }
  } else if (!(await has("public", "directory")) || !(await has("Cargo.toml", "file"))) {
    throw new Error(`"${dir.name}" is not the StudioCraft project folder (no public/ and Cargo.toml).`);
  }
}

export async function pickFolder(role: FolderRole): Promise<FileSystemDirectoryHandle> {
  const dir = await window.showDirectoryPicker!({ id: `studiocraft-${role}`, mode: role === "project" ? "readwrite" : "read" });
  await validateFolder(role, dir);
  await rememberFolder(role, dir).catch(() => undefined);
  return dir;
}

/** The remembered folder if permission is still granted, else the handle to re-request. */
export async function restoreFolder(role: FolderRole): Promise<{ handle: FileSystemDirectoryHandle; granted: boolean } | null> {
  const handle = await recallFolder(role).catch(() => undefined);
  if (!handle) return null;
  const mode = role === "project" ? "readwrite" : "read";
  return { handle, granted: (await handle.queryPermission({ mode })) === "granted" };
}

export async function regrant(role: FolderRole, handle: FileSystemDirectoryHandle): Promise<boolean> {
  return (await handle.requestPermission({ mode: role === "project" ? "readwrite" : "read" })) === "granted";
}

export async function listFiles(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const names: string[] = [];
  for await (const entry of dir.values()) {
    if (entry.kind === "file") names.push(entry.name);
  }
  return names.sort();
}

export async function readFile(dir: FileSystemDirectoryHandle, name: string): Promise<Uint8Array> {
  const file = await (await dir.getFileHandle(name)).getFile();
  return new Uint8Array(await file.arrayBuffer());
}

export async function readJson<T>(dir: FileSystemDirectoryHandle, name: string): Promise<T> {
  const file = await (await dir.getFileHandle(name)).getFile();
  return JSON.parse(await file.text()) as T;
}

export async function writeFile(dir: FileSystemDirectoryHandle, name: string, data: Uint8Array | string): Promise<void> {
  const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await writable.write(data as FileSystemWriteChunkType);
  await writable.close();
}

export const writeJson = (dir: FileSystemDirectoryHandle, name: string, value: unknown) =>
  writeFile(dir, name, `${JSON.stringify(value, null, 2)}\n`);

/** public/parts inside the project folder, created if missing. */
export async function partsDir(project: FileSystemDirectoryHandle): Promise<FileSystemDirectoryHandle> {
  const pub = await project.getDirectoryHandle("public", { create: true });
  return pub.getDirectoryHandle("parts", { create: true });
}
