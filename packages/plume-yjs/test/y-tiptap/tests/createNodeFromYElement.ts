// @ts-nocheck: upstream is not written for noUncheckedIndexedAccess.

import * as Y from "yjs";

import { createNodeFromYElement } from "../../../src/y-tiptap/lib/utils/conversion/createNodeFromYElement";
import { schema } from "../test-schema";
import { createEmptyMeta, expect, it } from "../upstream";

it("converts text with many formatting runs", () => {
  const document = new Y.Doc();
  try {
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    document.getXmlFragment("prosemirror").insert(0, [paragraph]);
    paragraph.insert(0, [text]);
    text.applyDelta(
      Array.from({ length: 150_000 }, (_, index) => ({
        insert: "a",
        attributes: index % 2 === 0 ? { strong: {} } : {},
      })),
    );

    const node = createNodeFromYElement(paragraph, schema, createEmptyMeta());

    expect(node?.childCount).toBe(150_000);
  } finally {
    document.destroy();
  }
});
