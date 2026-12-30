import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Builder } from "./app/Builder";
import { type Library, loadLibrary } from "./library/library";
import { useCoreVersion } from "./useCoreVersion";
import "./app/app.css";

function App() {
  const [library, setLibrary] = useState<Library | null>(null);
  const [error, setError] = useState<string | null>(null);
  const version = useCoreVersion();
  useEffect(() => {
    loadLibrary().then(setLibrary, (e: Error) => setError(e.message));
  }, []);
  if (library) return <Builder library={library} />;
  return (
    <main className="splash">
      <h1>StudioCraft</h1>
      <p>
        A free online 3D builder for MATRIX Robotics parts. Snap beams, gears, motors and wheels together, fasten them with real screws, and get a parts list, building instructions and renders.
      </p>
      <p className="muted">{error ? `Could not load the parts library: ${error}` : "Loading the MATRIX parts library…"}</p>
      <p className="muted">
        Core <span data-testid="core-version">{version}</span>
      </p>
    </main>
  );
}

function hasWebGL2(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}

if (hasWebGL2()) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
} else {
  // Keep index.html's introduction: search engine crawlers often have no 3D
  // graphics, and a crash here would leave them (and people) a blank page.
  document.getElementById("boot-status")!.textContent = "This browser can't show 3D graphics. To build, use a current version of Chrome or Edge with hardware acceleration turned on.";
}
