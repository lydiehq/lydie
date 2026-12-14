import { expect, test } from "bun:test";

import { snippetParts } from "./find.ts";

test("snippetParts splits marks without reading HTML", () => {
  expect(snippetParts("a <mark>b</mark> <i>c</i>")).toEqual([
    { text: "a ", mark: false },
    { text: "b", mark: true },
    { text: " <i>c</i>", mark: false },
  ]);
});
