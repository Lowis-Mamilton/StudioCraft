import { useEffect, useState } from "react";
import { loadCore } from "./core/loadCore";

/** Version string of the loaded WASM core, or an error message. */
export function useCoreVersion(): string {
  const [version, setVersion] = useState("loading…");
  useEffect(() => {
    loadCore()
      .then((core) => setVersion(core.core_version()))
      .catch((err: unknown) => setVersion(`failed: ${String(err)}`));
  }, []);
  return version;
}
