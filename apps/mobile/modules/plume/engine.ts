// The engine's bundle for this app: Plume with Lydie's schema, as one script the native view
// runs in JavaScriptCore. Built by `bun run build:plume` into ios/plume-engine.js.
import { schema } from "@lydie/markdown";
import { createHost, lydiePreset } from "@lydie/plume";

(globalThis as { Plume?: unknown }).Plume = createHost({ schema, preset: lydiePreset(schema) });
