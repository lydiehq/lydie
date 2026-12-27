import { expect, test } from "bun:test";
import { join } from "node:path";

import { schema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import { loadDefinition } from "@lydie/plume";
import type { Definition } from "@lydie/plume";
import { parseDefinition } from "@lydie/plume/definition";
import { htmlClipboard } from "@lydie/plume/html";
import { expectRecordings } from "@lydie/plume/testing";
import type { Suite } from "@lydie/plume/testing";
import type { Schema } from "prosemirror-model";

import { SCRIPTS } from "../test/conformance-scripts";
import { documents } from "../test/documents";
import { SUITE } from "../test/suite";
import { lydieDefinition } from "./index";
import type { FoldForm } from "./index";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

test("definitions/ holds what the builders make, and it is JSON all through", async () => {
  for (const [name, document] of Object.entries(documents())) {
    expect(parseDefinition(copy(document))).toEqual(document);
    expect(await Bun.file(join(import.meta.dir, "../definitions", name)).json()).toEqual(document);
  }
});

// Nothing of the document is left out for Lydie's schemas but underline, a role neither has a mark
// for, and what a hosted page's schema calls otherwise.
test("every block, rule and command is there on both schemas", () => {
  const folder = lydieDefinition(schema);
  const hosted = lydieDefinition(hostedSchema, { fold: "editor" });
  for (const part of ["rules", "commands", "keys", "track"] as const)
    expect(hosted[part]).toEqual(folder[part] as never);
  expect(Object.keys(hosted.blocks)).toEqual(Object.keys(folder.blocks));
  expect(folder.rules).toHaveLength(27);
});

// The path another engine takes: the document's text and nothing else, its schema included.
test("the recordings hold on definitions read from their text, schema and all", () => {
  const loaded = (own: Schema, fold: FoldForm): Suite[string]["preset"] => {
    return ({ tables }) => {
      const text = JSON.stringify(lydieDefinition(own, { fold, tables }));
      const definition = parseDefinition(JSON.parse(text)) as Definition;
      const { preset } = loadDefinition(definition, { schema: own, mac: true });
      return { ...preset, ...htmlClipboard(own, definition) };
    };
  };
  const suite: Suite = {
    lydie: { ...SUITE.lydie!, preset: loaded(schema, "markdown") },
    hosted: { ...SUITE.hosted!, preset: loaded(hostedSchema, "editor") },
  };
  expectRecordings(suite, SCRIPTS, join(import.meta.dir, "../conformance"));

  const own = (name: "lydie" | "hosted", from: Schema, fold: FoldForm): Suite[string] => {
    const text = JSON.stringify(lydieDefinition(from, { fold }));
    const { schema: made } = loadDefinition(JSON.parse(text) as Definition);
    return {
      ...SUITE[name]!,
      schema: made,
      preset: loaded(made, fold),
      parse: (written) => made.nodeFromJSON(SUITE[name]!.parse(written).toJSON()),
    };
  };
  expectRecordings(
    { lydie: own("lydie", schema, "markdown"), hosted: own("hosted", hostedSchema, "editor") },
    SCRIPTS,
    join(import.meta.dir, "../conformance"),
  );
}, 60_000);
