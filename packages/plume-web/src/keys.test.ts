import { expect, test } from "bun:test";

import { keyNames } from "./keys";

const press = (
  key: string,
  code: string,
  modifiers: Partial<Record<"alt" | "ctrl" | "meta" | "shift", boolean>>,
) => ({
  key,
  code,
  altKey: modifiers.alt ?? false,
  ctrlKey: modifiers.ctrl ?? false,
  metaKey: modifiers.meta ?? false,
  shiftKey: modifiers.shift ?? false,
});

test("off a Mac, Ctrl is Mod, and AltGr (Ctrl-Alt) types its character instead of a shortcut", () => {
  expect(keyNames(press("Z", "KeyZ", { ctrl: true, shift: true }), false)).toContain(
    "Ctrl-Shift-z",
  );
  // German layout: AltGr-2 types "²". Mod-Alt-2 is "Heading 2".
  expect(keyNames(press("²", "Digit2", { ctrl: true, alt: true }), false)).not.toContain(
    "Alt-Ctrl-2",
  );
  // Without AltGr in the way, Ctrl-Alt-2 is the shortcut.
  expect(keyNames(press("2", "Digit2", { ctrl: true, alt: true }), false)).toContain("Alt-Ctrl-2");
});
