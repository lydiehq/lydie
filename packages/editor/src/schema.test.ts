import { describe, expect, it } from "bun:test";

import { schema as markdownSchema } from "@lydie/markdown";
import { hostedSchema } from "@lydie/markdown/hosted-schema";
import type { Schema } from "@tiptap/pm/model";

import { getLydieSchema } from "./schema";
import { describeSchema } from "./schema-description";

// Everything a schema says but how it renders and parses, in its order. What the types work out
// (an atom because it is empty, a mark's exclusions) stands in for how a spec spells it.
function structure(schema: Schema) {
  const spelled = new Set(["toDOM", "parseDOM", "toText", "inline", "atom", "attrs", "inclusive"]);
  const rest = (spec: object) =>
    Object.fromEntries(
      Object.entries(spec)
        .filter(([key, value]) => !spelled.has(key) && key !== "excludes" && value !== undefined)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  const attributes = (spec: { attrs?: Record<string, object> | null | undefined }) =>
    Object.entries(spec.attrs ?? {}).map(([name, attribute]) => [name, rest(attribute)]);
  return {
    top: schema.topNodeType.name,
    nodes: Object.values(schema.nodes).map((type) => ({
      ...rest(type.spec),
      name: type.name,
      inline: type.isInline,
      atom: type.isAtom,
      selectable: type.spec.selectable !== false,
      attrs: attributes(type.spec),
    })),
    marks: Object.values(schema.marks).map((type) => ({
      ...rest(type.spec),
      name: type.name,
      inclusive: type.spec.inclusive !== false,
      excludes: Object.values(schema.marks)
        .filter((other) => type.excludes(other))
        .map((other) => other.name),
      attrs: attributes(type.spec),
    })),
  };
}

// The phone and anything else without TipTap opens hosted pages with that copy.
it("is the schema @lydie/markdown/hosted-schema gives to surfaces without TipTap", () => {
  expect(structure(hostedSchema)).toEqual(structure(getLydieSchema()));
  expect(structure(markdownSchema)).not.toEqual(structure(getLydieSchema()));
});

// This is the contract with @lydie/markdown. A change here must be matched there.
describe("Lydie schema", () => {
  // The test preload installs a DOM, so this runs the import in a plain Bun process.
  it("builds without a DOM", () => {
    const script = `
      const { getLydieSchema } = await import(${JSON.stringify(`${import.meta.dir}/schema.ts`)});
      console.log(typeof document, getLydieSchema().topNodeType.name);
    `;
    const result = Bun.spawnSync(["bun", "-e", script], { cwd: "/" });
    expect(result.stderr.toString()).toBe("");
    expect(result.stdout.toString().trim()).toBe("undefined doc");
  });

  it("matches the snapshot of every node, mark and attribute", () => {
    expect(describeSchema(getLydieSchema())).toMatchSnapshot();
  });

  it("accepts a document using every node", () => {
    const schema = getLydieSchema();
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { kind: "tip", title: "T", fold: "closed" },
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "x", marks: [{ type: "highlight" }] },
                { type: "wikiLink", attrs: { target: "Note", heading: "H" } },
                { type: "footnoteReference", attrs: { label: "1" } },
                { type: "mathInline", content: [{ type: "text", text: "a^2" }] },
                { type: "rawInline", attrs: { source: "<br>" } },
              ],
            },
          ],
        },
        { type: "embed", attrs: { target: "Note" } },
        { type: "mathBlock", content: [{ type: "text", text: "x" }] },
        { type: "rawBlock", attrs: { source: "<div></div>" } },
        {
          type: "directive",
          attrs: { name: "aside", attrs: { a: "b" } },
          content: [{ type: "paragraph" }],
        },
        {
          type: "columnList",
          content: [
            { type: "column", attrs: { width: 40 }, content: [{ type: "paragraph" }] },
            { type: "column", content: [{ type: "paragraph" }] },
          ],
        },
        {
          type: "footnoteDefinition",
          attrs: { label: "1" },
          content: [{ type: "paragraph" }],
        },
      ],
    });
    expect(() => doc.check()).not.toThrow();
  });
});
