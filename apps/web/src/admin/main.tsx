import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useCoreVersion } from "../useCoreVersion";

// Parts admin: STEP conversion and connector review (built in M1).
function Admin() {
  const version = useCoreVersion();
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: 24 }}>
      <h1>StudioCraft Parts Admin</h1>
      <p>
        Core: <span data-testid="core-version">{version}</span>
      </p>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Admin />
  </StrictMode>,
);
