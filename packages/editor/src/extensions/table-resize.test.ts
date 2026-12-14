import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";

import { createLydieExtensions } from "./index";
import { MIN_TABLE_COLUMN_WIDTH, resizeTableColumn } from "./table-resize";

it("moves only the column left of the border, in whole pixels, never below the minimum", () => {
  expect(resizeTableColumn([150, 200, 120], 1, 40)).toEqual([150, 240, 120]);
  expect(resizeTableColumn([150, 200, 120], 2, -30.4)).toEqual([150, 200, 90]);
  expect(resizeTableColumn([150.6, 200, 120], 0, -500)).toEqual([MIN_TABLE_COLUMN_WIDTH, 200, 120]);
  expect(resizeTableColumn([150, 200.4, 120], 0, 0)).toEqual([150, 200, 120]);
  expect(resizeTableColumn([150, 200], 1, 20_000)).toEqual([150, 9999]);
});

describe("dragging a column border", () => {
  let editor: Editor | undefined;
  let host: HTMLElement | undefined;
  afterEach(() => {
    editor?.destroy();
    host?.remove();
    editor = undefined;
    host = undefined;
  });

  const cell = (type: string, text: string) => ({
    type,
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  const pointer = (el: Element, type: string, clientX: number, buttons = 0) =>
    el.dispatchEvent(
      new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX, buttons }),
    );
  const colwidths = (target: Editor) => {
    const found: unknown[] = [];
    target.state.doc.descendants((node) => {
      if (node.type.name === "tableHeader" || node.type.name === "tableCell")
        found.push(node.attrs.colwidth);
    });
    return found;
  };

  it("writes nothing when the editor turns read-only during it", async () => {
    host = document.createElement("div");
    document.body.append(host);
    editor = new Editor({
      element: host,
      extensions: createLydieExtensions(),
      content: {
        type: "doc",
        content: [
          {
            type: "table",
            content: [
              { type: "tableRow", content: [cell("tableHeader", "a"), cell("tableHeader", "b")] },
            ],
          },
        ],
      },
    });
    // happy-dom has no layout: every box is empty, so the pointer at x 0 is on the first border.
    pointer(host.querySelector("th")!.firstElementChild!, "pointermove", 0);
    const handle = host.querySelector<HTMLElement>(".lydie-table-resize")!;
    expect(handle.hidden).toBe(false);
    pointer(handle, "pointerdown", 0, 1);
    pointer(handle, "pointermove", 120, 1);
    editor.setEditable(false);
    pointer(handle, "pointerup", 120);
    expect(colwidths(editor)).toEqual([null, null]);
  });
});
