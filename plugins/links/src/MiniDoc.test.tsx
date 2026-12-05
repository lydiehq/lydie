import { describe, expect, test } from "bun:test";

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MiniDoc } from "./MiniDoc.tsx";

type Element = ReactElement<{ children?: unknown; style?: { flexGrow?: number } }>;

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

describe("MiniDoc", () => {
  test("draws a column row with the editor's markup and widths", () => {
    const doc = MiniDoc({
      nodes: [
        {
          type: "columnList",
          content: [
            { type: "column", attrs: { width: 40 }, content: [paragraph("Left")] },
            { type: "column", attrs: { width: null }, content: [paragraph("Right")] },
          ],
        },
      ],
    }) as Element;
    const [blocks] = doc.props.children as [Element[]];
    const row = blocks[0]!;
    expect(row.props).toMatchObject({ "data-type": "column-list" });
    const columns = row.props.children as Element[];
    expect(columns.map((column) => column.props)).toMatchObject([
      { "data-type": "column", style: { flexGrow: 40 } },
      { "data-type": "column", style: { flexGrow: 60 } },
    ]);
    expect((columns[1]!.props.children as Element[])[0]!.type).toBe("p");
  });

  test("colours text and highlights with the editor's markup", () => {
    const html = renderToStaticMarkup(
      MiniDoc({
        nodes: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "a", marks: [{ type: "textColor", attrs: { color: "red" } }] },
              { type: "text", text: "b", marks: [{ type: "highlight", attrs: { color: "pink" } }] },
              { type: "text", text: "c", marks: [{ type: "highlight", attrs: { color: null } }] },
            ],
          },
        ],
      }),
    );
    expect(html).toContain('<span data-text-color="red">a</span>');
    expect(html).toContain('<mark data-color="pink">b</mark>');
    expect(html).toContain("<mark>c</mark>");
  });
});
