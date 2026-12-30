// The entry of the engine's script for folder pages: Plume with Markdown's schema, which a native view
// runs in a JavaScript engine of its own.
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
