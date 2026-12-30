import { afterEach, beforeEach, expect, test } from "bun:test";

import { takeFocus } from "./take-focus.ts";

let stop = () => {};
let field: HTMLTextAreaElement;
let text: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = `<div data-lydie-editor><div tabindex="0"></div></div><textarea></textarea>`;
  field = document.querySelector("textarea")!;
  text = document.querySelector<HTMLElement>("[tabindex]")!;
});
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

// Past the last time it looks.
const settled = () => new Promise((resolve) => setTimeout(resolve, 260));

test("focus that falls back to the text as the toolbar goes is taken again", async () => {
  stop = takeFocus(field);
  expect(document.activeElement).toBe(field);
  text.focus();
  await settled();
  expect(document.activeElement).toBe(field);
});

test("someone who presses in the text at once keeps the focus there", async () => {
  stop = takeFocus(field);
  text.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  text.focus();
  await settled();
  expect(document.activeElement).toBe(text);
});
