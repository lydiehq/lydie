import { lydieClipboard, lydiePreset } from "@lydie/plume-lydie";
import type { RunsOf } from "@lydie/plume-web/testing/recordings";

import { getLydieSchema } from "../src/schema";

const schema = getLydieSchema();

// Every recording on the web editor's own schema, where tables are always grids. The engine runs on it
// beside the editor, so what is compared is what the phone does with the same page.
const run = {
  name: "web",
  schema,
  preset: {
    ...lydiePreset(schema, { fold: "editor", mac: true, tables: "grid" }),
    ...lydieClipboard(schema),
  },
};
export const runsOf: RunsOf = ({ schema: name }) => [{ ...run, name }];
