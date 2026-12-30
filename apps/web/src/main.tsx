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
      <p>{error ? `Could not load the parts library: ${error}` : "Loading the MATRIX parts library…"}</p>
      <p className="muted">
        Core <span data-testid="core-version">{version}</span>
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
