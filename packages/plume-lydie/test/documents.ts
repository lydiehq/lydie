import { schema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";

import { lydieDefinition } from "../src/index";

// Tables as a grid of cells, as the phone and hosted pages draw them.
export const documents = () => ({
  "lydie.json": lydieDefinition(schema, { tables: "grid" }),
  "hosted.json": lydieDefinition(hostedSchema, {
    name: "lydie-hosted",
    fold: "editor",
    tables: "grid",
  }),
});
