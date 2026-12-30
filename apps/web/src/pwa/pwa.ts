// The installed app and offline use, seen from the page (ADR 0016): starts the
// service worker (sw.js), and keeps what the app shows about it.

import { useSyncExternalStore } from "react";

/** Chrome's and Edge's offer to install, kept until the user asks for it. */
interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}
interface LaunchedFile {
  getFile(): Promise<File>;
}
type LaunchWindow = Window & { launchQueue?: { setConsumer(fn: (p: { files?: LaunchedFile[] }) => void): void } };

export interface PwaState {
  /** This browser can keep the app on the device. */
  supported: boolean;
  /** The app itself is saved and opens without internet. */
  ready: boolean;
  /** Running in its own window. */
  installed: boolean;
  /** The browser can install it when asked. */
  installable: boolean;
  /** A new version is saved and waits for a reload. */
  update: boolean;
  /** Part files being saved. */
  saving: { done: number; total: number } | null;
}

const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
export const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

let state: PwaState = { supported: false, ready: false, installed: false, installable: false, update: false, saving: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<PwaState>) => {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const usePwa = () => useSyncExternalStore(subscribe, () => state);

let prompt: InstallPrompt | null = null;
let registration: ServiceWorkerRegistration | null = null;

const HOUR = 3_600_000;
/** Set once the user asked for all parts: later versions then fetch changed parts by themselves. */
const KEEP_ALL = "studiocraft-keep-all-parts";

export function startPwa() {
  set({ installed: standalone() });
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // offered in the menu instead
    prompt = e as InstallPrompt;
    set({ installable: true });
  });
  window.addEventListener("appinstalled", () => {
    prompt = null;
    set({ installable: false });
    void navigator.storage?.persist?.();
  });
  // Not on localhost: a saved copy would hide what was just built.
  if (!import.meta.env.PROD || !("serviceWorker" in navigator) || location.hostname === "localhost") return;
  set({ supported: true });
  const start = () => void register().catch((e) => console.warn("Offline use is not available", e));
  // The first visit draws the builder before it saves it.
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}

async function register() {
  const sw = navigator.serviceWorker;
  const first = !sw.controller;
  sw.addEventListener("controllerchange", () => {
    if (first) void keepUsedParts();
  }, { once: true });
  const reg = (registration = await sw.register(new URL("sw.js", document.baseURI)));
  const look = () => {
    if (reg.waiting && sw.controller) set({ update: true });
  };
  look();
  reg.addEventListener("updatefound", () => reg.installing?.addEventListener("statechange", look));
  void sw.ready.then(() => set({ ready: true }));
  let asked = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || Date.now() - asked < HOUR) return;
    asked = Date.now();
    reg.update().catch(() => undefined); // offline
  });
}

/** Parts loaded before the service worker ran are asked for again, now through it, so that it saves them. */
async function keepUsedParts() {
  const parts = new URL("parts/", document.baseURI).href;
  const used = performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.startsWith(parts));
  await fetchAll([...new Set(used)]);
}

/** Restarts into the new version. The model is saved as the page is left. */
export function applyUpdate() {
  navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
  registration?.waiting?.postMessage({ type: "update" });
}

export async function install() {
  const p = prompt;
  if (!p) return;
  prompt = null; // works only once
  await p.prompt();
  set({ installable: false });
}

/** Which of these part files are not saved, and their size in bytes. Null while there is no service worker. */
export async function missingFiles(files: string[]): Promise<{ missing: string[]; bytes: number } | null> {
  const worker = registration?.active;
  if (!worker) return null;
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => {
      const { missing, bytes } = e.data as { missing: string[]; bytes: number };
      resolve({ missing: missing.map((p) => p.slice("parts/".length)), bytes });
    };
    worker.postMessage({ type: "missing", paths: files.map((f) => `parts/${f}`) }, [port2]);
  });
}

async function fetchAll(urls: string[], onDone: () => void = () => {}) {
  const left = [...urls];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let url = left.shift(); url; url = left.shift()) {
        // Read to the end: the service worker saves it on the way. What fails is counted afterwards.
        await fetch(url).then((r) => r.arrayBuffer(), () => null).catch(() => null);
        onDone();
      }
    }),
  );
}

/** Saves all these part files on the device; resolves to the number that could not be saved. */
export async function saveFiles(files: string[]): Promise<number> {
  if (state.saving) return 0;
  localStorage.setItem(KEEP_ALL, "1");
  void navigator.storage?.persist?.(); // asks the browser not to clear them when space runs out
  const todo = (await missingFiles(files))?.missing ?? [];
  let done = 0;
  set({ saving: { done, total: todo.length } });
  const base = new URL("parts/", document.baseURI).href;
  await fetchAll(todo.map((f) => base + encodeURIComponent(f)), () => set({ saving: { done: ++done, total: todo.length } }));
  const left = (await missingFiles(files))?.missing.length ?? files.length;
  set({ saving: null });
  return left;
}

/** After an update: fetches changed parts if the user keeps all of them. */
export async function topUp(files: string[]) {
  if (!state.supported || localStorage.getItem(KEEP_ALL) !== "1") return;
  await navigator.serviceWorker.ready;
  await saveFiles(files);
}

/** Calls `open` when a model file is opened with the installed app. */
export function onLaunchedFile(open: (handle: LaunchedFile) => void) {
  (window as LaunchWindow).launchQueue?.setConsumer((p) => {
    if (p.files?.[0]) open(p.files[0]);
  });
}
