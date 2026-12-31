import { describe, expect, test } from "bun:test";

import type { Node } from "prosemirror-model";
import * as Y from "yjs";

import { readEditorDoc } from "./codec.ts";
import { applyFile, edit, editorSchema, fileText, fromFile, setProperty } from "./page.ts";

const HAND = `---
tags: [a, b]
status:   draft
---
# Trip notes


*   book the ferry
*   pack **light**

| day | km |
|:----|---:|
| one | 12 |

A line that ends here
and goes on below.
`;

function exchange(a: Y.Doc, b: Y.Doc) {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, toB);
  Y.applyUpdate(a, toA);
}

function joined(from: Y.Doc): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(from));
  return doc;
}

// The position just inside the first text block holding `word`, at the word's start.
function at(doc: Node, word: string): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && node.isTextblock && node.textContent.includes(word)) {
      found = pos + 1 + node.textContent.indexOf(word);
    }
    return found < 0;
  });
  if (found < 0) throw new Error(`no block holds ${word}`);
  return found;
}

const type = (doc: Y.Doc, before: string, text: string) =>
  edit(doc, (tr) => tr.insert(at(tr.doc, before), editorSchema().text(text)));

describe("a page's file", () => {
  test("a file written by hand comes back byte for byte, also on a device that joined later", () => {
    const a = new Y.Doc();
    fromFile(a, "Trip notes", HAND);
    expect(fileText(a)).toBe(HAND);
    expect(fileText(joined(a))).toBe(HAND);
  });

  test("an edit in one block leaves the hand-written bytes of every other block, on both devices", () => {
    const a = new Y.Doc();
    fromFile(a, "Trip notes", HAND);
    const b = joined(a);

    type(b, "A line", "Not ");
    exchange(a, b);

    const expected = HAND.replace(
      "A line that ends here\nand goes",
      "Not A line that ends here\nand goes",
    );
    expect(fileText(b)).toBe(expected);
    expect(fileText(a)).toBe(expected);
  });

  test("two people typing in the same paragraph at once both land, and the files agree", () => {
    const a = new Y.Doc();
    fromFile(a, "Note", "The quick fox jumps over the dog.\n");
    const b = joined(a);

    type(a, "fox", "brown ");
    type(b, "dog", "lazy ");
    exchange(a, b);

    expect(fileText(a)).toBe("The quick brown fox jumps over the lazy dog.\n");
    expect(fileText(b)).toBe(fileText(a));
  });

  test("a change another program made to the file merges with what was typed meanwhile", () => {
    const a = new Y.Doc();
    fromFile(a, "Trip notes", HAND);
    const b = joined(a);
    const onDisk = fileText(a);

    type(b, "book the ferry", "re");
    exchange(a, b);
    const result = applyFile(a, onDisk, onDisk.replace("| one | 12 |", "| one | 14 |"));
    exchange(a, b);

    expect(result.status).toBe("applied");
    expect(fileText(a)).toBe(
      HAND.replace("book the ferry", "rebook the ferry").replace("| one | 12 |", "| one | 14 |"),
    );
    expect(fileText(b)).toBe(fileText(a));
  });

  test("a file and a page that changed the same words: the page is kept and the clash reported", () => {
    const a = new Y.Doc();
    fromFile(a, "Note", "Meet at noon.\n");
    const onDisk = fileText(a);
    type(a, "noon", "high ");

    const result = applyFile(a, onDisk, "Meet at midnight.\n");

    expect(result.status).toBe("conflict");
    expect(result.text).toBe("Meet at high noon.\n");
    expect(fileText(a)).toBe("Meet at high noon.\n");
  });

  test("properties set on two devices at once: different keys both land, the same key ends the same", () => {
    const a = new Y.Doc();
    fromFile(a, "Row", "---\nstatus: open\n---\nBody.\n");
    const b = joined(a);

    setProperty(a, "status", "done");
    setProperty(b, "owner", "maya");
    exchange(a, b);
    expect(fileText(a)).toBe("---\nstatus: done\nowner: maya\n---\nBody.\n");
    expect(fileText(b)).toBe(fileText(a));

    setProperty(a, "owner", "noor");
    setProperty(b, "owner", "omar");
    exchange(a, b);
    expect(fileText(b)).toBe(fileText(a));
    expect(fileText(a)).toMatch(/owner: (noor|omar)\n/);
  });

  test("what the editor would hold is what the file says", () => {
    const a = new Y.Doc();
    fromFile(a, "Trip notes", HAND);
    type(a, "pack", "un");
    const b = new Y.Doc();
    fromFile(b, "Trip notes", fileText(a));
    expect(readEditorDoc(b).doc.toJSON()).toEqual(readEditorDoc(a).doc.toJSON());
  });
});

describe("a file edited outside", () => {
  test("without a property any more takes it from the page", () => {
    const doc = new Y.Doc();
    fromFile(doc, "A", "---\na: 1\nb: 2\n---\nBody.\n");
    const text = fileText(doc);
    applyFile(doc, text, text.replace("a: 1\n", ""));
    expect(fileText(doc)).toBe("---\nb: 2\n---\nBody.\n");
  });
});

test("the gap written by hand after a block goes with the block it led to", () => {
  const doc = new Y.Doc();
  fromFile(doc, "A", "*   one\n\n\n\nSecond.\n\n\nThird.\n");
  edit(doc, (tr) => {
    const start = tr.doc.child(0).nodeSize;
    tr.delete(start, start + tr.doc.child(1).nodeSize);
  });
  expect(fileText(doc)).toBe("*   one\n\nThird.\n");
});
