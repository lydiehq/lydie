import { expect, test } from "bun:test";

import { isSchemeMessage, toolbarIcon } from "./toolbar-icon.ts";

test("a white mark on a dark toolbar, a black one otherwise", () => {
  expect(toolbarIcon(true)[16]).toBe("icons/mark-white-16.png");
  expect(toolbarIcon(false)[32]).toBe("icons/mark-black-32.png");
});

test("only a scheme message changes the icon", () => {
  expect(isSchemeMessage({ type: "scheme", dark: true })).toBe(true);
  expect(isSchemeMessage({ type: "scheme" })).toBe(false);
  expect(isSchemeMessage("scheme")).toBe(false);
});
