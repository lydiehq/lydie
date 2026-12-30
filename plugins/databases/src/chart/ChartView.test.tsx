import { afterEach, expect, test } from "bun:test";

import { cleanup, render } from "@testing-library/react";

import { ValueTag } from "./ChartView.tsx";

afterEach(cleanup);

test.each([
  ["the last point", 390],
  ["the first point", 45],
])("a long value's tag stays inside the drawing at %s", (_, x) => {
  const { container } = render(
    <svg>
      <ValueTag x={x} y={60} right={400} text="Nov 16 · €148,150.00" />
    </svg>,
  );
  const left = Number(/translate\(([-\d.]+)/.exec(container.querySelector("g")!.outerHTML)![1]);
  const width = Number(container.querySelector("rect")!.getAttribute("width"));
  // The value axis takes the first 44.
  expect(left).toBeGreaterThanOrEqual(44);
  expect(left + width).toBeLessThanOrEqual(400);
});
