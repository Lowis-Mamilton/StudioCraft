// Worker-thread entry: lets the TypeScript worker import extensionless modules.
import { register } from "tsx/esm/api";

register();
await import("./convert-worker.ts");
