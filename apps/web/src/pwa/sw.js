// The service worker (ADR 0016): StudioCraft opens and works without internet.
//
// The build (tools/pwa-plugin.ts) puts two constants in front of this file:
//   FILES  every file the app can ask for: { path: [content hash, bytes] }
//   SHELL  the paths needed to open the app, saved when it is first visited
// All other files, the parts, are saved when they are first used, or all at
// once from the app. Files are kept by hash, so an update downloads only what
// changed, and a half-updated server can never mix versions.

const CACHE = "studiocraft-files-v1";
const BASE = self.registration.scope;
const LAST = `${BASE}__last-version`;
const AT_ONCE = 6;

const urlOf = (path) => BASE + path.split("/").map(encodeURIComponent).join("/");
const keyOf = (path) => `${urlOf(path)}?v=${FILES[path][0]}`;

/** The app's path of a URL, or null when it is somewhere else. */
function pathOf(href) {
  const url = new URL(href);
  const base = new URL(BASE);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return null;
  return decodeURIComponent(url.pathname.slice(base.pathname.length)) || "index.html";
}

async function hashOf(data) {
  const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...sum.subarray(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const underway = new Map();

/** Downloads a file and saves it, if it is the version this worker belongs to. */
function download(path) {
  let p = underway.get(path);
  if (!p) {
    p = (async () => {
      let r;
      // The browser's own copy may be older: then ask the server.
      for (const cache of ["default", "reload"]) {
        r = await fetch(urlOf(path), { cache });
        if (!r.ok) break;
        const data = await r.arrayBuffer();
        const saved = (await hashOf(data)) === FILES[path][0];
        r = new Response(data, { headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream" } });
        if (!saved) continue;
        // A full disk must not stop the app from getting its file.
        const kept = await (await caches.open(CACHE)).put(keyOf(path), r.clone()).then(() => true, () => false);
        return { response: r, kept };
      }
      return { response: r, kept: false };
    })().finally(() => underway.delete(path));
    underway.set(path, p);
  }
  return p;
}

async function serve(path) {
  const hit = await (await caches.open(CACHE)).match(keyOf(path));
  return hit ?? (await download(path)).response.clone();
}

/** Runs `work` on every item, a few at a time. */
async function each(items, work) {
  const left = [...items];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (left.length) await work(left.shift());
    }),
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // What an interrupted install or the previous version saved is not downloaded again.
      await each(SHELL, async (path) => {
        if (!(await cache.match(keyOf(path))) && !(await download(path)).kept) throw new Error(`Could not save ${path}`);
      });
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // Other tabs may still run the previous version: its files stay until the next one.
      const last = (await (await cache.match(LAST))?.json()) ?? [];
      const now = Object.keys(FILES).map(keyOf);
      const keep = new Set([...last, ...now, LAST]);
      for (const request of await cache.keys()) if (!keep.has(request.url)) await cache.delete(request);
      await cache.put(LAST, Response.json(now));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const path = pathOf(event.request.url);
  if (path === null) return;
  if (Object.hasOwn(FILES, path)) event.respondWith(serve(path));
  // A file of the previous version, for a tab that still runs it.
  else if (path.startsWith("assets/")) event.respondWith(caches.match(event.request, { cacheName: CACHE, ignoreSearch: true }).then((hit) => hit ?? fetch(event.request)));
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "update") void self.skipWaiting();
  if (event.data?.type === "missing") {
    // Which of these files are not saved yet, and their size.
    event.waitUntil(
      (async () => {
        const saved = new Set((await (await caches.open(CACHE)).keys()).map((r) => r.url));
        const missing = event.data.paths.filter((p) => Object.hasOwn(FILES, p) && !saved.has(keyOf(p)));
        event.ports[0].postMessage({ missing, bytes: missing.reduce((n, p) => n + FILES[p][1], 0) });
      })(),
    );
  }
});
