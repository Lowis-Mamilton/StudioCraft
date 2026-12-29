import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useCoreVersion } from "./useCoreVersion";

// M0 shell: proves the build, the WASM core and deployment work end to end.
// The builder UI arrives in M2, after the parts library (M1) is complete.
function App() {
  const version = useCoreVersion();
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 24 }}>
      <h1>StudioCraft</h1>
      <p>MATRIX Robotics builder — under construction.</p>
      <p>
        Core: <span data-testid="core-version">{version}</span>
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
