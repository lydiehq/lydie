// Files with CRLF line endings (written on Windows, or by an editor set to them) read the same as
// LF files, and saving one keeps CRLF: untouched lines keep their bytes, new lines get CRLF.
import { describe, expect, test } from "bun:test";

import { extract, parse, reconcile, save } from "./index";

const lf = [
  "---",
  "title: Plans",
  "tags:",
  "  - work",
  "  - q3",
  "---",
  "# Plans",
  "",
  "Some *text* with a [[Link]] and [md](Other.md) #tag",
  "continued on a second line.",
  "",
  "- one",
  "  - nested",
  "- two",
  "",
  "> [!note] A callout",
  "> inside",
  "",
  "```ts",
  "const x = 1;",
  "```",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "$$",
  "x^2",
  "$$",
  "",
  "Last paragraph ^block",
  "",
].join("\n");
const crlf = lf.replaceAll("\n", "\r\n");

// Offsets differ by the CRs; what the file means must not.
function meaning(source: string) {
  const parsed = parse(source);
  const { links, headings, tags, blockIds, text, properties } = extract(source);
  return {
    doc: parsed.doc.toJSON(),
    properties: parsed.properties,
    fallbacks: parsed.fallbacks.map((f) => f.kind),
    links: links.map((l) => ({ ...l, from: 0, to: 0 })),
    headings: headings.map((h) => h.text),
    tags,
    blockIds: blockIds.map((b) => b.id),
    text,
    extracted: properties,
  };
}

describe("CRLF files", () => {
  test("parse and extract the same as LF", () => {
    expect(parse(crlf).eol).toBe("\r\n");
    expect(meaning(crlf)).toEqual(meaning(lf));
  });

  test("a save without edits is byte-identical", () => {
    const original = parse(crlf);
    expect(save({ original, doc: original.doc }).source).toBe(crlf);
  });

  test("an edited block and a new block get CRLF, the rest keeps its bytes", () => {
    const edited = parse(lf.replace("Last paragraph", "Last edited paragraph") + "\nAdded\n");
    const result = save({ original: parse(crlf), doc: edited.doc });
    expect(result.verified).toBe(true);
    expect(result.source).toBe(
      crlf.replace("Last paragraph", "Last edited paragraph") + "\r\nAdded\r\n",
    );
    expect(result.source.replaceAll("\r\n", "")).not.toContain("\n");
  });

  test("a property edit keeps CRLF in the frontmatter", () => {
    const original = parse(crlf);
    const result = save({
      original,
      doc: original.doc,
      properties: { ...original.properties, status: "draft" },
    });
    expect(result.source).toBe(crlf.replace("---\r\n# Plans", "status: draft\r\n---\r\n# Plans"));
  });

  test("an edit on disk merges into an open CRLF document", () => {
    const base = parse(crlf);
    const disk = crlf.replace("- two", "- two (from disk)");
    const ours = parse(lf.replace("# Plans", "# Our plans")).doc;
    const result = reconcile({ base, disk, doc: ours });
    expect(result.status).toBe("clean");
    if (result.status !== "clean") return;
    expect(result.source).toBe(disk.replace("# Plans", "# Our plans"));
    expect(result.parse.eol).toBe("\r\n");
  });
});
