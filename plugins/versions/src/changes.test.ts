import { expect, test } from "bun:test";

import { changesSince } from "./changes.ts";

// [-removed-] and {+added+}, each stretch after the number of lines left out before it.
const read = (version: string, now: string) =>
  changesSince(version, now).map(
    ({ skipped, pieces }) =>
      `${skipped}: ${pieces
        .map(({ kind, text }) =>
          kind === "same" ? text : kind === "added" ? `{+${text}+}` : `[-${text}-]`,
        )
        .join("")}`,
  );

test("a word changed in a paragraph shows as that word", () => {
  expect(
    read("The ferry leaves at nine on Friday.\n", "The ferry leaves at ten on Friday.\n"),
  ).toEqual(["0: The ferry leaves at [-nine-]{+ten+} on Friday."]);
});

test("lines far from a change are left out", () => {
  const page = ["a", "b", "c", "d", "e", "f", "g", "h"];
  expect(read(page.join("\n"), page.with(5, "new").join("\n"))).toEqual([
    "3: d\ne\n[-f\n-]{+new+}\ng\nh\n",
  ]);
});

test("a paragraph added, and one removed", () => {
  expect(read("One.\n", "One.\n\nTwo.\n")).toEqual(["0: One.\n{+\nTwo.+}"]);
  expect(read("One.\n\nTwo.\n", "One.\n")).toEqual(["0: One.\n[-\nTwo.-]"]);
});

test("a rewritten paragraph is the old one, then the new one", () => {
  expect(read("Bring boots and a tent.", "Nobody camps there anymore.")).toEqual([
    "0: [-Bring boots and a tent.\n-]{+Nobody camps there anymore.+}",
  ]);
});

test("the same text, also with other line ends, has no changes", () => {
  expect(read("One.\r\n\r\nTwo.\r\n", "One.\n\nTwo.")).toEqual([]);
});
