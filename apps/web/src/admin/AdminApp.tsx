// Parts admin: converts the catalog's STEP files into StudioCraft parts and
// lets a reviewer check and correct the recognized connectors. ADR 0002.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type CatalogMapping, mapCatalog, type PartSource, type Product } from "../parts/catalog";
import {
  buildIndex,
  CONNECTOR_KINDS,
  CONNECTOR_LABELS,
  type ConnectorKind,
  type FeatureInfo,
  mergePartFile,
  type PartAnalysis,
  type PartConnector,
  type PartFile,
  sha256Hex,
} from "../parts/partFile";
import { useCoreVersion } from "../useCoreVersion";
import { Converter } from "./converter";
import {
  type FolderRole,
  fileSystemAccessSupported,
  listFiles,
  partsDir,
  pickFolder,
  readFile,
  readJson,
  regrant,
  restoreFolder,
  writeFile,
  writeJson,
} from "./folders";
import { KIND_COLORS, PartViewer } from "./PartViewer";

type RowStatus = "new" | "auto" | "reviewed";
type Filter = "all" | "new" | "auto" | "reviewed" | "orphan" | "missing";

interface Folders {
  project: FileSystemDirectoryHandle | null;
  catalog: FileSystemDirectoryHandle | null;
}

interface Job {
  total: number;
  done: number;
  current: string;
  errors: { id: string; message: string }[];
}

const fmt = (n: number) => n.toLocaleString("en-US");

export function AdminApp() {
  const coreVersion = useCoreVersion();
  const [folders, setFolders] = useState<Folders>({ project: null, catalog: null });
  const [pending, setPending] = useState<Partial<Record<FolderRole, FileSystemDirectoryHandle>>>({});
  const [mapping, setMapping] = useState<CatalogMapping | null>(null);
  const [parts, setParts] = useState<Map<string, PartFile>>(new Map());
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const converter = useRef(new Converter());
  const glbCache = useRef(new Map<string, Uint8Array>());
  const analysisCache = useRef(new Map<string, PartAnalysis>());
  const partsRef = useRef(parts);
  partsRef.current = parts;

  const notify = (text: string, error = false) => setMessage({ text, error });

  // Reconnect remembered folders after a reload.
  useEffect(() => {
    if (!fileSystemAccessSupported()) return;
    for (const role of ["project", "catalog"] as const) {
      void restoreFolder(role).then((r) => {
        if (!r) return;
        if (r.granted) setFolders((f) => ({ ...f, [role]: r.handle }));
        else setPending((p) => ({ ...p, [role]: r.handle }));
      });
    }
    const c = converter.current;
    return () => c.dispose();
  }, []);

  // Catalog: products and the STEP files in cad/.
  useEffect(() => {
    const dir = folders.catalog;
    if (!dir) return;
    (async () => {
      const [prods, cad] = await Promise.all([readJson<Product[]>(dir, "products.json"), dir.getDirectoryHandle("cad").then(listFiles)]);
      setMapping(mapCatalog(prods, cad));
    })().catch((e: unknown) => notify(`Could not read the catalog: ${String(e)}`, true));
  }, [folders.catalog]);

  // Existing part files in public/parts.
  useEffect(() => {
    const dir = folders.project;
    if (!dir) return;
    (async () => {
      const pdir = await partsDir(dir);
      const names = (await listFiles(pdir)).filter((n) => n.endsWith(".json") && n !== "index.json");
      const loaded = await Promise.all(names.map((n) => readJson<PartFile>(pdir, n)));
      setParts(new Map(loaded.map((p) => [p.id, p])));
    })().catch((e: unknown) => notify(`Could not read public/parts: ${String(e)}`, true));
  }, [folders.project]);

  const connect = async (role: FolderRole) => {
    try {
      const remembered = pending[role];
      const handle = remembered && (await regrant(role, remembered)) ? remembered : await pickFolder(role);
      setFolders((f) => ({ ...f, [role]: handle }));
      setPending((p) => ({ ...p, [role]: undefined }));
    } catch (e) {
      if ((e as Error).name !== "AbortError") notify((e as Error).message, true);
    }
  };

  const statusOf = useCallback((id: string): RowStatus => parts.get(id)?.review.status ?? "new", [parts]);

  const counts = useMemo(() => {
    const sources = mapping?.sources ?? [];
    return {
      sources: sources.length,
      new: sources.filter((s) => statusOf(s.id) === "new").length,
      auto: sources.filter((s) => statusOf(s.id) === "auto").length,
      reviewed: sources.filter((s) => statusOf(s.id) === "reviewed").length,
      orphan: sources.filter((s) => !s.productCode).length,
      missing: mapping?.missingStep.length ?? 0,
      na: mapping?.notApplicable.length ?? 0,
    };
  }, [mapping, statusOf]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sources = mapping?.sources ?? [];
    return sources.filter((s) => {
      if (filter === "orphan" && s.productCode) return false;
      if ((filter === "new" || filter === "auto" || filter === "reviewed") && statusOf(s.id) !== filter) return false;
      return !q || [s.id, s.productCode ?? "", s.name, s.category ?? ""].some((v) => v.toLowerCase().includes(q));
    });
  }, [mapping, filter, search, statusOf]);

  const missingRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (mapping?.missingStep ?? []).filter((p) => !q || [p.code, p.name, p.category].some((v) => v.toLowerCase().includes(q)));
  }, [mapping, search]);

  const saveIndex = async (all: Map<string, PartFile>) => {
    if (!folders.project) return;
    await writeJson(await partsDir(folders.project), "index.json", buildIndex([...all.values()]));
  };

  /** Converts one source and writes its files; returns the new part file. */
  const convertOne = async (source: PartSource): Promise<PartFile> => {
    const { project, catalog } = folders;
    if (!project || !catalog) throw new Error("Connect both folders first.");
    const bytes = await readFile(await catalog.getDirectoryHandle("cad"), source.stepFile);
    const sha256 = await sha256Hex(bytes);
    const result = await converter.current.convert(source.id, bytes.slice());
    const mesh = { glb: `${source.id}.glb`, lod: `${source.id}.lod.glb`, triangles: result.mesh.triangles, lodTriangles: result.mesh.lodTriangles, colors: result.mesh.colors };
    const part = mergePartFile(partsRef.current.get(source.id), {
      id: source.id,
      productCode: source.productCode,
      name: source.name,
      source: { file: source.stepFile, sha256, bytes: bytes.byteLength },
      analysis: result.analysis,
      mesh,
      meshBounds: { min: result.mesh.boundsMin, max: result.mesh.boundsMax },
      recognizer: result.recognizer,
    });
    const pdir = await partsDir(project);
    await writeFile(pdir, mesh.glb, result.mesh.glb);
    await writeFile(pdir, mesh.lod, result.mesh.lod);
    await writeJson(pdir, `${source.id}.json`, part);
    glbCache.current.set(source.id, result.mesh.glb);
    analysisCache.current.set(source.id, result.analysis);
    return part;
  };

  const convertMany = async (sources: PartSource[]) => {
    if (job || sources.length === 0) return;
    const next = new Map(partsRef.current);
    const state: Job = { total: sources.length, done: 0, current: "", errors: [] };
    setJob({ ...state });
    for (const s of sources) {
      state.current = s.id;
      setJob({ ...state });
      try {
        next.set(s.id, await convertOne(s));
        setParts(new Map(next));
      } catch (e) {
        state.errors.push({ id: s.id, message: (e as Error).message });
      }
      state.done += 1;
      setJob({ ...state });
    }
    await saveIndex(next).catch((e: unknown) => state.errors.push({ id: "index.json", message: String(e) }));
    setJob(null);
    notify(
      state.errors.length
        ? `Converted ${state.done - state.errors.length} of ${state.total}; ${state.errors.length} failed: ${state.errors.map((e) => `${e.id} (${e.message})`).join("; ")}`
        : `Converted ${state.total} part${state.total === 1 ? "" : "s"}.`,
      state.errors.length > 0,
    );
  };

  const savePart = async (part: PartFile) => {
    if (!folders.project) return;
    const next = new Map(partsRef.current).set(part.id, part);
    await writeJson(await partsDir(folders.project), `${part.id}.json`, part);
    await saveIndex(next);
    setParts(next);
  };

  const ready = folders.project && folders.catalog;
  const selectedSource = mapping?.sources.find((s) => s.id === selectedId) ?? null;

  return (
    <div className="admin">
      <header className="admin-header">
        <h1>StudioCraft Parts Admin</h1>
        <span className="muted">
          core <span data-testid="core-version">{coreVersion}</span>
        </span>
        <div className="folders">
          {(["project", "catalog"] as const).map((role) => (
            <button key={role} className={folders[role] ? "folder connected" : "folder"} onClick={() => void connect(role)} disabled={!fileSystemAccessSupported()}>
              {role === "project" ? "StudioCraft folder" : "Catalog folder"}: {folders[role]?.name ?? (pending[role] ? `reconnect ${pending[role]!.name}` : "connect…")}
            </button>
          ))}
        </div>
      </header>

      {!fileSystemAccessSupported() && <p className="banner error">This page needs Chrome or Edge (File System Access API).</p>}
      {message && (
        <p className={message.error ? "banner error" : "banner"} onClick={() => setMessage(null)}>
          {message.text}
        </p>
      )}

      {ready && mapping ? (
        <div className="admin-body">
          <section className="list">
            <div className="summary">
              {(
                [
                  ["all", `${fmt(counts.sources)} STEP parts`],
                  ["new", `${fmt(counts.new)} not converted`],
                  ["auto", `${fmt(counts.auto)} to review`],
                  ["reviewed", `${fmt(counts.reviewed)} reviewed`],
                  ["orphan", `${fmt(counts.orphan)} without product`],
                  ["missing", `${fmt(counts.missing)} products without STEP`],
                ] as [Filter, string][]
              ).map(([f, label]) => (
                <button key={f} className={filter === f ? "chip active" : "chip"} onClick={() => setFilter(f)}>
                  {label}
                </button>
              ))}
              <span className="muted">{fmt(counts.na)} products need no CAD</span>
            </div>
            <div className="toolbar">
              <input type="search" placeholder="Search id, code, name, category" value={search} onChange={(e) => setSearch(e.target.value)} />
              <button disabled={!!job || counts.new === 0} onClick={() => void convertMany((mapping.sources ?? []).filter((s) => statusOf(s.id) === "new"))}>
                Convert {fmt(counts.new)} new
              </button>
              <button disabled={!!job || rows.length === 0 || filter === "missing"} onClick={() => void convertMany(rows)}>
                Re-convert {fmt(rows.length)} shown
              </button>
            </div>
            {job && (
              <div className="progress">
                <progress max={job.total} value={job.done} /> {job.done}/{job.total} — {job.current}
              </div>
            )}
            <div className="table-wrap">
              {filter === "missing" ? (
                <table>
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th>Name</th>
                      <th>Category</th>
                      <th>CAD file listed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {missingRows.map((p) => (
                      <tr key={p.code}>
                        <td>{p.code}</td>
                        <td>{p.name}</td>
                        <td>{p.category}</td>
                        <td>{p.cad?.length ? <span className="status auto">{p.cad.join(", ")} not in cad/</span> : <span className="muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Part</th>
                      <th>Product</th>
                      <th>Name</th>
                      <th>Status</th>
                      <th className="num">Connectors</th>
                      <th className="num">Triangles</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((s) => {
                      const p = parts.get(s.id);
                      const status = statusOf(s.id);
                      return (
                        <tr key={s.id} className={s.id === selectedId ? "selected" : undefined} onClick={() => setSelectedId(s.id)}>
                          <td>{s.id}</td>
                          <td>{s.productCode ?? <span className="muted">—</span>}</td>
                          <td>{s.name}</td>
                          <td>
                            <span className={`status ${status}`}>{status === "new" ? "not converted" : status === "auto" ? "to review" : "reviewed"}</span>
                          </td>
                          <td className="num">{p ? p.connectors.length : ""}</td>
                          <td className="num">{p ? fmt(p.mesh.triangles) : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {selectedSource && (
            <ReviewPanel
              key={selectedSource.id}
              source={selectedSource}
              part={parts.get(selectedSource.id) ?? null}
              busy={!!job}
              loadGlb={async (part) => {
                const cached = glbCache.current.get(part.id);
                if (cached) return cached;
                const bytes = await readFile(await partsDir(folders.project!), part.mesh.glb);
                glbCache.current.set(part.id, bytes);
                return bytes;
              }}
              analysis={analysisCache.current.get(selectedSource.id) ?? null}
              onConvert={() => convertMany([selectedSource])}
              onSave={savePart}
              onClose={() => setSelectedId(null)}
            />
          )}
        </div>
      ) : (
        <p className="hint">
          Connect the <b>StudioCraft folder</b> (this project; part files go to <code>public/parts</code>) and the <b>Catalog folder</b> (MATRIX-BOM-GENERATOR, with <code>products.json</code> and{" "}
          <code>cad/</code>).
        </p>
      )}
    </div>
  );
}

interface ReviewProps {
  source: PartSource;
  part: PartFile | null;
  busy: boolean;
  analysis: PartAnalysis | null;
  loadGlb: (part: PartFile) => Promise<Uint8Array>;
  onConvert: () => Promise<void>;
  onSave: (part: PartFile) => Promise<void>;
  onClose: () => void;
}

function ReviewPanel({ source, part, busy, analysis, loadGlb, onConvert, onSave, onClose }: ReviewProps) {
  const [draft, setDraft] = useState<PartConnector[]>(part?.connectors ?? []);
  const [glb, setGlb] = useState<Uint8Array | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [showFeatures, setShowFeatures] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => setDraft(part?.connectors ?? []), [part]);
  useEffect(() => {
    if (!part) return;
    let live = true;
    void loadGlb(part).then((b) => live && setGlb(b));
    return () => {
      live = false;
    };
  }, [part, loadGlb]);

  const features: FeatureInfo[] = analysis?.features ?? [];
  const dirty = part !== null && JSON.stringify(draft) !== JSON.stringify(part.connectors);
  const nextId = () => `c${draft.reduce((m, c) => Math.max(m, Number(c.id.slice(1)) || 0), 0) + 1}`;

  const setKind = (id: string, kind: ConnectorKind) => setDraft((d) => d.map((c) => (c.id === id ? { ...c, kind, origin: "manual" } : c)));
  const remove = (id: string) => setDraft((d) => d.filter((c) => c.id !== id));
  const promote = (f: FeatureInfo, kind: ConnectorKind) =>
    setDraft((d) => [...d, { id: nextId(), kind, position: f.start, axis: f.axis, length: f.length, radius: f.radius, origin: "manual" }]);

  const save = async (reviewed: boolean) => {
    if (!part) return;
    setSaving(true);
    try {
      await onSave({
        ...part,
        connectors: draft,
        review: reviewed ? { status: "reviewed", reviewedAt: new Date().toISOString().slice(0, 10) } : { status: "auto" },
      });
    } finally {
      setSaving(false);
    }
  };

  const selectedFeature = selected?.startsWith("f") ? features[Number(selected.slice(1))] : undefined;

  return (
    <aside className="review">
      <div className="review-head">
        <div>
          <h2>{source.id}</h2>
          <p className="muted">
            {source.name} · {source.stepFile}
            {part ? ` · ${part.solids} solid${part.solids === 1 ? "" : "s"}` : ""}
          </p>
        </div>
        <button className="ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>

      {!part ? (
        <div className="empty">
          <p>Not converted yet.</p>
          <button disabled={busy} onClick={() => void onConvert()}>
            Convert
          </button>
        </div>
      ) : (
        <>
          <PartViewer glb={glb} connectors={draft} features={features} showFeatures={showFeatures} selected={selected} onSelect={setSelected} />
          <div className="review-actions">
            <label>
              <input type="checkbox" checked={showFeatures} onChange={(e) => setShowFeatures(e.target.checked)} disabled={!analysis} /> Show other cylinders
              {!analysis && <span className="muted"> (re-convert to list them)</span>}
            </label>
            <span className="spacer" />
            <button disabled={busy} onClick={() => void onConvert()}>
              Re-convert
            </button>
            <button disabled={!dirty || saving} onClick={() => void save(false)}>
              Save
            </button>
            <button className="primary" disabled={saving} onClick={() => void save(true)}>
              {part.review.status === "reviewed" && !dirty ? "Reviewed ✓" : "Save as reviewed"}
            </button>
          </div>
          {part.review.note && <p className="banner">{part.review.note}</p>}

          {selectedFeature && (
            <div className="feature-card">
              <b>Cylinder</b> {selectedFeature.concave ? "hole" : "boss"} r={selectedFeature.radius.toFixed(2)} mm, {selectedFeature.coverageDeg.toFixed(0)}°, length {selectedFeature.length.toFixed(2)} mm
              {selectedFeature.internal ? " (filled by another solid)" : ""}
              <select defaultValue="" onChange={(e) => e.target.value && promote(selectedFeature, e.target.value as ConnectorKind)}>
                <option value="">Add as connector…</option>
                {CONNECTOR_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {CONNECTOR_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
          )}

          <table className="connectors">
            <thead>
              <tr>
                <th>#</th>
                <th>Type</th>
                <th className="num">Ø mm</th>
                <th className="num">Length</th>
                <th>Origin</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {draft.map((c) => (
                <tr key={c.id} className={c.id === selected ? "selected" : undefined} onClick={() => setSelected(c.id)}>
                  <td>
                    <span className="swatch" style={{ background: KIND_COLORS[c.kind] }} />
                    {c.id}
                  </td>
                  <td>
                    <select value={c.kind} onChange={(e) => setKind(c.id, e.target.value as ConnectorKind)} onClick={(e) => e.stopPropagation()}>
                      {CONNECTOR_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {CONNECTOR_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="num">{(c.radius * 2).toFixed(2)}</td>
                  <td className="num">{c.length.toFixed(2)}</td>
                  <td>{c.origin}</td>
                  <td>
                    <button
                      className="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        remove(c.id);
                      }}
                      aria-label={`Delete ${c.id}`}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </aside>
  );
}
