import { describe, expect, test } from "bun:test";

import type { Node } from "prosemirror-model";
import * as Y from "yjs";

import { readEditorDoc } from "./codec.ts";
import {
  applyFile,
  edit,
  editorSchema,
  fileNote,
  fileText,
  fromFile,
  setProperty,
} from "./page.ts";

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

const page = (text: string) => {
  const doc = new Y.Doc();
  fromFile(doc, "A", text);
  return doc;
};

describe("a file edited outside", () => {
  test("above and below where someone types meanwhile leaves what they typed", () => {
    const a = page("One.\n\n# Two\n\nThree.\n\n- four\n");
    const b = joined(a);
    const onDisk = fileText(a);
    const three = onDisk.replace("Three.", "Three.\n\nBetween.");
    applyFile(a, onDisk, `Top.\n\n${three}\nLast.\n`);
    type(b, "Two", "Typed ");
    type(b, "four", "typed ");
    exchange(a, b);
    expect(fileText(a)).toBe(
      "Top.\n\nOne.\n\n# Typed Two\n\nThree.\n\nBetween.\n\n- typed four\n\nLast.\n",
    );
  });

  test("in its body does not bring back a property someone deleted meanwhile", () => {
    const a = page("---\nstatus: open\nowner: m\n---\nBody.\n");
    const b = joined(a);
    const onDisk = fileText(a);
    applyFile(b, onDisk, onDisk.replace("status: open\n", ""));
    exchange(a, b);
    const { status } = applyFile(a, onDisk, onDisk.replace("Body.", "Body, edited."));
    expect([status, fileText(a)]).toEqual(["applied", "---\nowner: m\n---\nBody, edited.\n"]);
  });

  test("to have a key twice keeps both lines, and each key takes what is set later", () => {
    const text = "---\nstatus: open\nowner: m\nowner: n\n---\nBody.\n";
    const a = page("---\nstatus: open\nowner: m\n---\nBody.\n");
    const b = joined(a);
    applyFile(a, fileText(a), text);
    expect(fileText(a)).toBe(text);
    setProperty(b, "status", "done");
    exchange(a, b);
    expect(fileText(a)).toBe(text.replace("open", "done"));
    setProperty(a, "status", "closed");
    setProperty(a, "owner", "o");
    expect(fileText(a)).toBe("---\nstatus: closed\nowner: o\n---\nBody.\n");
    applyFile(a, fileText(a), text);
    applyFile(a, text, text.replace("owner: m\n", ""));
    expect(fileText(a)).toBe("---\nstatus: open\nowner: n\n---\nBody.\n");
  });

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

describe("bytes that are easy to lose", () => {
  test.each([
    "\uFEFFHello.\n",
    "\uFEFF---\na: 1\n---\nHello.\n",
    "---\n---\nHello.\n",
    "---\r\n---\r\nHello.\r\n",
    "---\r\na: 1\r\n---\r\n# T\r\n\r\n* x\r\n* y\r\n",
    "one\r\n\r\ntwo\n\nthree\r\n",
    "no newline at the end",
    "",
  ])("%j is written as it was read", (text) => {
    expect(fileText(joined(page(text)))).toBe(text);
  });

  test("a file with Windows line endings keeps them where it is edited", () => {
    const doc = page("---\r\na: 1\r\n---\r\n# T\r\n\r\n* x\r\n* y\r\n\r\nEnd\r\n");
    type(doc, "T", "New ");
    type(doc, "y", "list ");
    setProperty(doc, "a", "2");
    setProperty(doc, "b", "3");
    const text = fileText(doc);
    expect(text).toBe(
      "---\r\na: 2\r\nb: 3\r\n---\r\n# New T\r\n\r\n- x\r\n- list y\r\n\r\nEnd\r\n",
    );
    applyFile(doc, text, text.replaceAll("\r\n", "\n"));
    type(doc, "End", "The ");
    expect(fileText(doc)).not.toContain("\r");
  });

  test("a property set in a file with a mark in front and no properties keeps the mark in front", () => {
    const doc = page("\uFEFFHello.\n");
    setProperty(doc, "a", "1");
    expect(fileText(doc)).toBe("\uFEFF---\na: 1\n---\nHello.\n");
  });
});

// Something a newer app wrote, after so many blocks this one knows.
function withUnknown(text: string, after: number, block = future()) {
  const doc = page(text);
  doc.getXmlFragment("default").insert(after, [block]);
  return doc;
}
const element = (name: string, text: string, attributes: Record<string, unknown> = {}) => {
  const el = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value as string);
  el.insert(0, [new Y.XmlText(text)]);
  return el;
};
const future = () => element("futureBlock", "From the future.", { depth: "3" });
const blocks = (doc: Y.Doc) =>
  doc
    .getXmlFragment("default")
    .toArray()
    .map((el) => (el as Y.XmlElement).toString());

describe("a page with a block this app does not know", () => {
  const unknown = '<futureblock depth="3">From the future.</futureblock>';

  test("takes edits to the blocks around it from its file, and keeps it as it is", () => {
    const doc = withUnknown("*   One.\n\nTwo.\n\n# Three\n", 1);
    const other = joined(doc);
    const text = fileText(doc);
    expect(text).toContain("Two.");
    const edited = `Before.\n\n${text.replace("One.", "One, edited.").replace("Two.", "Two too.\n\nNew.")}\nLast.\n`;
    const { status } = applyFile(doc, text, edited);
    expect([status, fileText(doc)]).toEqual(["applied", edited]);
    expect(blocks(doc).filter((b) => b === unknown)).toHaveLength(1);
    expect(blocks(doc).findIndex((b) => b === unknown)).toBe(2);
    const heading = other.getXmlFragment("default").get(3) as Y.XmlElement;
    (heading.get(0) as Y.XmlText).insert(0, "Number ");
    exchange(doc, other);
    expect(fileText(other)).toContain("# Number Three");
    expect(blocks(other)).toEqual(blocks(doc));
  });

  test("keeps it when the blocks beside it, or all others, are deleted from the file", () => {
    for (const next of ["Two.\n", "One.\n", "\n", ""]) {
      const doc = withUnknown("One.\n\nTwo.\n", 1);
      const text = fileText(doc);
      expect(applyFile(doc, text, next).status).toBe("applied");
      expect(blocks(doc).filter((b) => b === unknown)).toHaveLength(1);
      expect(fileText(doc).trim()).toBe(next.trim());
    }
  });

  test("keeps a known block with something unknown in it, and says so when the file changes that one", () => {
    const strange = element("heading", "Coloured", { level: 2, colour: "red" });
    const doc = withUnknown("One.\n\nTwo.\n", 1, strange);
    const text = fileText(doc);
    expect(text).toContain("Coloured");
    const before = blocks(doc)[1];
    expect(applyFile(doc, text, text.replace("Two.", "Two, edited.")).status).toBe("applied");
    expect(blocks(doc)[1]).toBe(before);
    const now = fileText(doc);
    const refused = applyFile(doc, now, now.replace("Coloured", "Plain").replace("One.", "Uno."));
    expect(refused).toMatchObject({ status: "conflict", text: now });
    expect(blocks(doc)[1]).toBe(before);
    expect(fileText(doc)).toBe(now);
  });

  test("has no text beside its snapshot, which a newer app would take for all of it", () => {
    expect(fileNote("", withUnknown("One.\n", 1))).toBeNull();
    expect(fileNote("", page("One.\n"))).not.toBeNull();
  });
});
