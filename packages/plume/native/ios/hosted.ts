// The engine with a hosted page's schema, for the conformance recordings that ask for it.
import { hostedSchema } from "@lydie/markdown/hosted-schema";

import { htmlClipboard } from "../../src/html/index";
import { createHost, lydiePreset } from "../../src/index";

declare const PLUME_TABLES: "grid" | "object";

const preset = lydiePreset(hostedSchema, { mac: true, tables: PLUME_TABLES, fold: "editor" });
(globalThis as { Plume?: unknown }).Plume = createHost({
  schema: hostedSchema,
  preset: { ...preset, ...htmlClipboard(hostedSchema) },
});
