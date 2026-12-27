import { parse, schema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import type { Suite } from "@lydie/plume/testing";
import type { Schema } from "prosemirror-model";

import { lydieClipboard, lydiePreset } from "../src/index";
import type { LydiePresetOptions } from "../src/index";

const on = (schema: Schema) => ({
  schema,
  preset: (choice: LydiePresetOptions) => ({
    ...lydiePreset(schema, { ...choice, mac: true }),
    ...lydieClipboard(schema),
  }),
  parse: (text: string) => parse(text).doc,
});

// "lydie" is a folder's page (Markdown's schema), "hosted" a hosted workspace's (the web editor's).
export const SUITE: Suite = {
  lydie: on(schema),
  hosted: { ...on(hostedSchema), choice: { fold: "editor" } },
};
