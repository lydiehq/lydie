import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { runIn } from "@lydie/plume-web/testing/recordings";
import type { RunsOf } from "@lydie/plume-web/testing/recordings";

import { lydiePreset } from "../src/index";
import { SUITE } from "./suite";

const own = runIn(SUITE);

// A recording's own schema, and for a folder's grid tables also the web editor's, whose cells hold
// blocks.
export const runsOf: RunsOf = (script) => {
  const runs = own(script);
  if (script.schema === "lydie" && script.preset.tables === "grid") {
    runs.push({
      name: "lydie, blocks in a cell",
      schema: hostedSchema,
      preset: lydiePreset(hostedSchema, { mac: true, tables: "grid", fold: "editor" }),
    });
  }
  return runs;
};
