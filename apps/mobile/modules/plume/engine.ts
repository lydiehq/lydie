// The engine's bundle for this app: Plume with Lydie's schema, as one script the native view runs
// in JavaScriptCore. Built by `bun run build:plume` into ios/plume-engine.js; the iOS proof
// (packages/plume/native/ios) bundles this file too.
//
// `PLUME_TABLES` (a `bun build --define`) chooses how tables reach the view: "grid" (cells as
// blocks, edited in place) unless it is "object" (one read-only object, cells edited in a sheet).
import { schema } from "@lydie/markdown";
import { createHost } from "@lydie/plume";
import { lydieClipboard, lydiePreset } from "@lydie/plume-lydie";

declare const PLUME_TABLES: string | undefined;
const tables = typeof PLUME_TABLES === "string" && PLUME_TABLES === "object" ? "object" : "grid";

const preset = { ...lydiePreset(schema, { mac: true, tables }), ...lydieClipboard(schema) };

(globalThis as { Plume?: unknown }).Plume = createHost({ schema, preset });
