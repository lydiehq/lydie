import { standardPreset } from "@lydie/plume";
import { parse } from "@lydie/plume/testing/markdown";
import { SAMPLES } from "@lydie/plume/testing/samples";
import { testSchema as schema } from "@lydie/plume/testing/schema";

import type { Setup } from "./setup";

export const STANDARD: Setup = {
  schema,
  preset: standardPreset(schema, { mac: true }),
  grid: standardPreset(schema, { mac: true, tables: "grid" }),
  parse,
  docs: Object.fromEntries(
    Object.entries(SAMPLES).map(([name, markdown]) => [name, parse(markdown).doc]),
  ),
  edited: ["lists", "quotes", "mixed"],
};
