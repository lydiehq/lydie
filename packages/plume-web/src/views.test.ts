import { afterEach, expect, test } from "bun:test";

import { standardPreset, standardSchema } from "@lydie/plume";

import { createEditor } from "./editor";
import type { Editor } from "./editor";

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
  document.body.replaceChildren();
});

test.each([
  ["link", { href: "https://a.co", title: "A" }],
  ["bold", {}],
])("a %s the browser draws again is still one", async (name, attrs) => {
  const element = document.body.appendChild(document.createElement("div"));
  const marks = [{ type: name, attrs }];
  const content = [
    { type: "text", marks, text: "link" },
    { type: "text", text: " z" },
  ];
  const doc = { type: "doc", content: [{ type: "paragraph", content }] };
  editor = createEditor(element, {
    schema: standardSchema,
    preset: standardPreset(standardSchema),
    doc,
  });
  const { view } = editor;
  const before = view.state.doc.firstChild!.firstChild!.marks;
  const drawn = view.dom.querySelector(`[data-mark=${name}]`)!;
  const again = drawn.cloneNode() as Element;
  again.append("liknk");
  drawn.replaceWith(again);
  await Bun.sleep(30);
  const text = view.state.doc.firstChild!.firstChild!;
  expect(text.text).toBe("liknk");
  expect(text.marks).toEqual(before);
});
