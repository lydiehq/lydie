import { afterEach, expect, test } from "bun:test";

import { onButtonPress, onTextClick } from "./press";

afterEach(() => document.body.replaceChildren());

const mouse = (type: string, x: number, more: MouseEventInit = {}) =>
  new MouseEvent(type, { bubbles: true, clientX: x, clientY: 10, detail: 1, ...more });

test("a click in the text is one where the pointer stayed, without Shift; the rest is handled", () => {
  let clicks = 0;
  const handle = onTextClick((_view: null, _event: MouseEvent) => {
    clicks++;
    return false;
  });
  document.body.dispatchEvent(mouse("mousedown", 100));
  expect(handle(null, mouse("mouseup", 102))).toBe(false);
  expect(handle(null, mouse("mouseup", 160))).toBe(true);
  expect(handle(null, mouse("mouseup", 100, { shiftKey: true }))).toBe(true);
  expect(clicks).toBe(1);
});

test("a button acts where it was pressed, and on a key", () => {
  const button = document.body.appendChild(document.createElement("button"));
  let pressed = 0;
  onButtonPress(button, () => pressed++);
  const press = mouse("mousedown", 100, { cancelable: true });
  button.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  button.dispatchEvent(mouse("click", 101));
  expect(pressed).toBe(1);
  button.dispatchEvent(mouse("mousedown", 100));
  button.dispatchEvent(mouse("click", 130));
  expect(pressed).toBe(1);
  button.dispatchEvent(mouse("click", 0, { detail: 0 }));
  expect(pressed).toBe(2);
});
