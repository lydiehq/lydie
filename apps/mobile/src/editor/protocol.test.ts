import { describe, expect, test } from "bun:test";

import { decodeToNative, decodeToWeb, encodeMessage, externalUrl } from "./protocol";
import type { ToNativeMessage, ToWebMessage } from "./protocol";

const insets = { top: 0, right: 0, bottom: 34, left: 0 };

const toWeb: ToWebMessage[] = [
  {
    type: "init",
    docId: "a",
    markdown: "# Hi   </script>\r\n",
    editable: true,
    colorScheme: "dark",
    fontScale: 1.2,
    insets,
  },
  { type: "setContent", docId: "a", markdown: "" },
  { type: "setEditable", editable: false },
  { type: "setAppearance", colorScheme: "light", fontScale: 1 },
  { type: "setInsets", insets },
  { type: "command", command: "taskList" },
  { type: "flush", id: 3 },
];

const toNative: ToNativeMessage[] = [
  { type: "ready" },
  { type: "rendered", docId: "a" },
  { type: "change", docId: "a", markdown: "x", revision: 1 },
  {
    type: "state",
    state: {
      docId: "a",
      focused: true,
      marks: ["bold"],
      block: "paragraph",
      hasSelection: false,
      canUndo: true,
      canRedo: false,
      canIndent: false,
      canOutdent: false,
    },
  },
  { type: "openLink", docId: "a", link: { kind: "href", href: "https://example.com" } },
  {
    type: "openLink",
    docId: "a",
    link: { kind: "wiki", target: "Note", heading: "Part", blockId: null },
  },
  { type: "flushed", id: 3 },
  { type: "error", message: "no" },
];

describe("protocol", () => {
  test.each(toWeb)("carries $type to the page", (message) => {
    const decoded = decodeToWeb(encodeMessage(message));
    expect(decoded).toEqual({ ok: true, message });
  });

  test.each(toNative)("carries $type to the app", (message) => {
    const decoded = decodeToNative(encodeMessage(message));
    expect(decoded).toEqual({ ok: true, message });
  });

  test("refuses another version", () => {
    const other = JSON.stringify({ v: 2, type: "ready" });
    expect(decodeToNative(other)).toEqual({
      ok: false,
      error: "Message has version 2, expected 1",
    });
    expect(decodeToNative(JSON.stringify({ type: "ready" })).ok).toBe(false);
  });

  test.each([
    undefined,
    null,
    {},
    "",
    "null",
    "[]",
    "not json",
    '{"v":1}',
    '{"v":1,"type":"eval","code":"1"}',
    '{"v":1,"type":"command","command":"deleteEverything"}',
    '{"v":1,"type":"init","docId":"a"}',
    '{"v":1,"type":"setInsets","insets":{"top":-1,"right":0,"bottom":0,"left":0}}',
  ])("refuses %p", (data) => {
    expect(decodeToWeb(data).ok).toBe(false);
  });

  test("a direction's messages are not taken from the other side", () => {
    expect(decodeToWeb(encodeMessage({ type: "ready" })).ok).toBe(false);
    expect(decodeToNative(encodeMessage({ type: "flush", id: 1 })).ok).toBe(false);
  });

  test("an error never holds the message's content", () => {
    const decoded = decodeToWeb(
      JSON.stringify({ v: 1, type: "setContent", docId: 5, markdown: "a secret" }),
    );
    expect(decoded.ok).toBe(false);
    expect(JSON.stringify(decoded)).not.toContain("secret");
  });

  test("only web, mail and phone links leave the app", () => {
    const of = (href: string) => externalUrl({ kind: "href", href });
    expect(of("https://example.com/a")).toBe("https://example.com/a");
    expect(of("mailto:a@example.com")).toBe("mailto:a@example.com");
    for (const href of ["javascript:alert(1)", "file:///etc/passwd", "Note.md", "app-settings:"]) {
      expect(of(href)).toBeNull();
    }
    expect(externalUrl({ kind: "wiki", target: "https://a", heading: null, blockId: null })).toBe(
      null,
    );
  });
});
