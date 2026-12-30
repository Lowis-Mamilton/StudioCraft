import { CheckCircle2, Download, MonitorDown, Share, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Library } from "../library/library";
import { install, isApple, missingFiles, saveFiles, usePwa } from "../pwa/pwa";

/** Every file a device needs to use all parts: connectors, the small mesh (also for thumbnails) and the mesh it draws. */
export const partFilesFor = (library: Library, meshFile: (part: string) => string) => [...library.parts.values()].flatMap((p) => [...new Set([`${p.id}.json`, p.lod, meshFile(p.id)])]);

const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;

/** Installing the app and saving the parts on the device (ADR 0016). */
export function OfflineDialog({ library, meshFile, onClose }: { library: Library; meshFile: (part: string) => string; onClose: () => void }) {
  const pwa = usePwa();
  const [left, setLeft] = useState<{ files: number; usable: number; bytes: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const total = library.parts.size;
  const saving = pwa.saving;

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  useEffect(() => {
    if (!pwa.ready || saving) return;
    let live = true;
    void missingFiles(partFilesFor(library, meshFile)).then((m) => {
      if (!live || !m) return;
      const missing = new Set(m.missing);
      // A part can be built with before its thumbnail's mesh is here.
      const usable = [...library.parts.values()].filter((p) => !missing.has(`${p.id}.json`) && !missing.has(meshFile(p.id))).length;
      setLeft({ files: missing.size, usable, bytes: m.bytes });
    });
    return () => {
      live = false;
    };
  }, [pwa.ready, saving, library, meshFile]);

  const saveAll = async () => {
    setFailed(false);
    setFailed((await saveFiles(partFilesFor(library, meshFile))) > 0);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal offline" role="dialog" aria-modal="true" aria-label="Install and offline use" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>Install and offline use</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close" autoFocus>
            <X size={20} />
          </button>
        </header>
        <div className="offline-body">
          <section>
            <h3>App</h3>
            {pwa.installed ? (
              <p>StudioCraft is installed on this device.</p>
            ) : pwa.installable ? (
              <>
                <p>Get StudioCraft its own icon and window.</p>
                <button className="btn primary" onClick={() => void install()}>
                  <MonitorDown size={18} /> Install StudioCraft
                </button>
              </>
            ) : isApple() ? (
              <p>
                In Safari, tap Share <Share size={16} aria-hidden />, then Add to Home Screen.
              </p>
            ) : (
              <p>Open your browser's menu and choose Install, or Add to Home screen. Chrome and Edge can do this. If StudioCraft is already installed, open it from your apps.</p>
            )}
          </section>
          <section>
            <h3>Without internet</h3>
            {!pwa.supported ? (
              <p>This browser can't keep StudioCraft on the device.</p>
            ) : !pwa.ready ? (
              <p role="status">Saving StudioCraft on this device. Stay online until this is done.</p>
            ) : saving ? (
              <>
                <p role="status">
                  Saving parts: {saving.done} of {saving.total} files. You can keep building.
                </p>
                <progress value={saving.done} max={saving.total || 1} aria-label="Parts saved" />
              </>
            ) : left?.files === 0 ? (
              <p role="status" className="offline-ok">
                <CheckCircle2 size={18} aria-hidden /> StudioCraft and all {total} parts are saved on this device.
              </p>
            ) : (
              <>
                <p>StudioCraft opens without internet, with the parts you have used before.</p>
                {left && (
                  <p role="status">
                    {left.usable} of {total} parts are saved on this device.
                  </p>
                )}
                {failed && <p className="offline-failed">Some parts could not be saved. Check your connection and free space, then try again.</p>}
                <button className="btn" disabled={!left} onClick={() => void saveAll()}>
                  <Download size={18} /> Save all parts{left ? ` (${megabytes(left.bytes)})` : ""}
                </button>
              </>
            )}
          </section>
          <p className="muted">New store prices and the MATRIX Store cart need internet.</p>
        </div>
      </div>
    </div>
  );
}
