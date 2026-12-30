import { expect, test } from "bun:test";

import { Fragment } from "prosemirror-model";

import { testSchema as schema } from "../test/schema";
import { topLevelChanges } from "./changes";

const p = (text: string) => schema.nodes.paragraph!.create(null, schema.text(text));

// Edits in several places between two saves: a block put in, one changed, one taken out.
test("separate edits are separate replacements, each in the earlier document's indexes", () => {
  const a = p("a");
  const b = p("b");
  const c = p("c");
  const f = p("f");
  const before = Fragment.fromArray([a, b, c, p("d"), p("e"), f]);
  const after = Fragment.fromArray([a, p("x"), b, c, p("d2"), f]);
  expect(topLevelChanges(before, after)).toEqual({
    replacements: [
      { from: 1, to: 1, nodes: [p("x").toJSON()] },
      { from: 3, to: 5, nodes: [p("d2").toJSON()] },
    ],
    count: 6,
  });
  expect(topLevelChanges(before, before)).toBeNull();
});
