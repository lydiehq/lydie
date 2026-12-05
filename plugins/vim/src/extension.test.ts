import { expect, test } from "bun:test";

import { pressOf } from "./extension.ts";

const event = (key: string, held: Partial<KeyboardEvent> = {}) =>
  ({ key, ...held }) as KeyboardEvent;

test("letters, digits and the named keys are Vim's", () => {
  expect(pressOf(event("d"))).toEqual({ key: "d" });
  expect(pressOf(event("G", { shiftKey: true }))).toEqual({ key: "G" });
  expect(pressOf(event("Escape"))).toEqual({ key: "Escape" });
  expect(pressOf(event("Enter"))).toEqual({ key: "Enter" });
  expect(pressOf(event("Tab"))).toEqual({ key: "Tab" });
});

test("Ctrl with a letter is one key, lower case", () => {
  expect(pressOf(event("r", { ctrlKey: true }))).toEqual({ key: "r", ctrl: true });
  expect(pressOf(event("D", { ctrlKey: true, shiftKey: true }))).toEqual({ key: "d", ctrl: true });
});

test("Cmd shortcuts, arrows and keys that compose a character stay the editor's", () => {
  expect(pressOf(event("b", { metaKey: true }))).toBeNull();
  expect(pressOf(event("ArrowDown"))).toBeNull();
  expect(pressOf(event("Shift"))).toBeNull();
  expect(pressOf(event("Dead", { altKey: true }))).toBeNull();
  expect(pressOf(event("a", { isComposing: true }))).toBeNull();
  expect(pressOf(event("Tab", { shiftKey: true }))).toBeNull();
  expect(pressOf(event("Backspace", { altKey: true }))).toBeNull();
});

test("Option and AltGr type the brackets Vim needs on layouts that have them there", () => {
  expect(pressOf(event("{", { altKey: true, shiftKey: true }))).toEqual({ key: "{" });
  expect(pressOf(event("$", { altKey: true, ctrlKey: true }))).toEqual({ key: "$" });
  // Option with a letter types something else: not a command, and not swallowed.
  expect(pressOf(event("å", { altKey: true }))).toBeNull();
});
