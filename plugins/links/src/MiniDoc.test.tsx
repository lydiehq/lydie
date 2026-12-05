import { describe, expect, test } from "bun:test";

import { isValidElement } from "react";
import type { ReactElement, ReactNode } from "react";

import { MiniDoc } from "./MiniDoc.tsx";

type Props = { children?: ReactNode; style?: { flexGrow?: number } };

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

function flexGrows(node: ReactNode): number[] {
  if (Array.isArray(node)) return node.flatMap(flexGrows);
  if (!isValidElement(node)) return [];
  const { props } = node as ReactElement<Props>;
  const own = props.style?.flexGrow;
  return [...(own === undefined ? [] : [own]), ...flexGrows(props.children)];
}

describe("MiniDoc", () => {
  test("a column without a width takes the rest of the row", () => {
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
    });
    expect(flexGrows(doc)).toEqual([40, 60]);
  });
});
