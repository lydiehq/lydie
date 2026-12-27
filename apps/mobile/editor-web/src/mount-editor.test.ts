// The whole path on the web side: an `init` message, edits in the mounted editor, and the `change`
// messages that come out.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { act } from "react";

import { encodeMessage } from "../../src/editor/protocol.ts";
import type { EditorCommand, ToNativeMessage, ToWebMessage } from "../../src/editor/protocol.ts";
import { mountEditor } from "./mount-editor.tsx";

type Change = Extract<ToNativeMessage, { type: "change" }>;

let sent: ToNativeMessage[];
let root: HTMLElement;
let mounted: { unmount(): void };

// The editor's view, as ProseMirror leaves it on its element.
type View = {
  state: {
    doc: {
      descendants(visit: (node: { text?: string }, pos: number) => void): void;
    };
    tr: { insertText(text: string, from: number, to: number): unknown };
  };
  dispatch(tr: unknown): void;
};
const view = () => {
  const dom = root.querySelector(".ProseMirror") as unknown as { editor: { view: View } };
  return dom.editor.view;
};

async function send(message: ToWebMessage) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: encodeMessage(message) }));
  });
}

const open = (docId: string, markdown: string) =>
  send({
    type: "init",
    docId,
    markdown,
    editable: true,
    colorScheme: "light",
    fontScale: 1,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
  });

function put(text: string, by: string) {
  const { state } = view();
  let at = -1;
  state.doc.descendants((node, pos) => {
    const index = node.text?.indexOf(text) ?? -1;
    if (at < 0 && index >= 0) at = pos + index;
  });
  if (at < 0) throw new Error(`No "${text}" in the document`);
  view().dispatch(state.tr.insertText(by, at, at + text.length));
}

// Replaces text in the document, as typing over it would.
async function replace(text: string, by: string) {
  await act(async () => put(text, by));
}

const command = (name: EditorCommand) => send({ type: "command", command: name });

async function changes(): Promise<Change[]> {
  await send({ type: "flush", id: 1 });
  expect(sent.filter((m) => m.type === "error")).toEqual([]);
  return sent.filter((m): m is Change => m.type === "change");
}

beforeEach(async () => {
  sent = [];
  root = document.createElement("div");
  document.body.append(root);
  await act(async () => {
    mounted = mountEditor(root, (message) => sent.push(message));
  });
});

afterEach(async () => {
  await act(async () => mounted.unmount());
  root.remove();
});

// Markdown written every way Lydie would not write it itself.
const ODD = [
  "Setext title",
  "============",
  "",
  "Some __bold__ and _italic_,  two spaces,\\",
  "a break and [[Page#Part|a page]].",
  "",
  "* One",
  "* Two",
  "    * Nested with four",
  "",
  "1) First",
  "2) Second",
  "",
  "> [!tip]- Folded",
  "> Hidden",
  "",
  "|a|b|",
  "|-|:-:|",
  "|1|2|",
  "",
  "~~~js",
  "const x = 1",
  "~~~",
  "",
  "***",
  "",
  "![alt](image.png)",
  "",
  "![[Board.base]]",
  "",
  "<div>html</div>",
  "",
  "",
  "Last line without an end",
].join("\n");

describe("load → save", () => {
  test("says it is ready once, before any document", () => {
    expect(sent).toEqual([{ type: "ready" }]);
  });

  test.each([
    ["odd Markdown", ODD],
    ["CRLF", ODD.replaceAll("\n", "\r\n")],
    ["an empty body", ""],
    ["blank lines only", "\n\n"],
  ])("%s: touched and put back, it is not reported at all", async (_name, markdown) => {
    await open("a", markdown);
    expect(await changes()).toEqual([]);
    if (!markdown.includes("Nested")) return;
    // Both before the save timer can run: a save in between would rightly be reported.
    await act(async () => {
      put("Nested", "Changed");
      put("Changed", "Nested");
    });
    expect(await changes()).toEqual([]);
  });

  test.each([
    ["LF", ODD],
    ["CRLF", ODD.replaceAll("\n", "\r\n")],
  ])("an edit changes only its block (%s)", async (_name, markdown) => {
    for (const [from, to] of [
      ["Setext", "Renamed"],
      ["Two", "2"],
      ["Second", "Next"],
      ["Hidden", "Shown"],
      ["const x", "let y"],
      ["Last line", "The end"],
    ] as const) {
      sent = [];
      await open(from, markdown);
      await replace(from, to);
      const [change, ...more] = await changes();
      expect(more).toEqual([]);
      expect(change?.docId).toBe(from);
      // The line edited, and around a setext title its underline, may be written anew.
      const before = markdown.split("\n");
      const after = change!.markdown.split("\n");
      const same = before.filter((line) => after.includes(line)).length;
      expect(change!.markdown).toContain(to);
      expect(before.length - same).toBeLessThanOrEqual(from === "const x" ? 3 : 2);
    }
  });

  test("saves splice into the last one", async () => {
    await open("a", ODD);
    await replace("Two", "2");
    await changes();
    await replace("2", "Two");
    const all = await changes();
    expect(all.map((c) => c.revision)).toEqual([1, 2]);
    expect(all[1]!.markdown).toBe(ODD);
  });

  test("the Markdown fixtures come back byte for byte", async () => {
    const dir = join(import.meta.dir, "../../../../packages/markdown/fixtures");
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".md"))
      .sort();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        readFileSync(join(dir, file)),
      );
      await open(file, text);
      // An edit undone: the document is serialised, and must give the same bytes.
      const { state } = view();
      let first: string | undefined;
      state.doc.descendants((node) => void (first ??= node.text));
      if (first === undefined) continue;
      await replace(first, `${first}x`);
      await replace(`${first}x`, first);
    }
    expect(await changes()).toEqual([]);
  });
});

describe("one page, many documents", () => {
  test("opening another document reports the last one's edits, as its own", async () => {
    await open("a", "First\n");
    await replace("First", "Edited");
    await open("b", "Second\n");
    await command("undo");
    await replace("Second", "Other");
    expect(await changes()).toEqual([
      { type: "change", docId: "a", markdown: "Edited\n", revision: 1 },
      { type: "change", docId: "b", markdown: "Other\n", revision: 2 },
    ]);
  });

  test("edits are reported by themselves after a pause", async () => {
    await open("a", "First\n");
    await replace("First", "Edited");
    expect(sent.some((m) => m.type === "change")).toBe(false);
    const isReported = () => sent.some((m) => m.type === "change" && m.markdown === "Edited\n");
    const deadline = Date.now() + 10_000;
    while (!isReported() && Date.now() < deadline) await act(async () => Bun.sleep(20));
    expect(isReported()).toBe(true);
  });
});

describe("changes from outside", () => {
  test("are shown, not reported, and the next edit builds on them", async () => {
    await open("a", "One\n\nTwo\n");
    await send({ type: "setContent", docId: "a", markdown: "One\n\n* New\n\nTwo\n" });
    expect(root.textContent).toContain("New");
    expect(await changes()).toEqual([]);
    await replace("Two", "2");
    expect((await changes())[0]!.markdown).toBe("One\n\n* New\n\n2\n");
  });

  test("wait for unsaved edits, skip our own saves, and are only for the open document", async () => {
    await open("a", "One\n");
    await replace("One", "Typed");
    await send({ type: "setContent", docId: "a", markdown: "Elsewhere\n" });
    await changes();
    await replace("Typed", "Typed more");
    await changes();
    await send({ type: "setContent", docId: "a", markdown: "Typed\n" });
    await send({ type: "setContent", docId: "b", markdown: "Another\n" });
    expect(root.querySelector(".ProseMirror")!.textContent).toBe("Typed more");
  });
});

describe("commands", () => {
  test.each([
    ["heading1", "# Text\n"],
    ["bulletList", "- Text\n"],
    ["orderedList", "1. Text\n"],
    ["taskList", "- [ ] Text\n"],
    ["blockquote", "> Text\n"],
    ["codeBlock", "```\nText\n```\n"],
  ] as const)("%s, and back", async (name, expected) => {
    await open("a", "Text\n");
    await command(name);
    expect((await changes())[0]!.markdown).toBe(expected);
    await command(name);
    expect((await changes())[1]!.markdown).toBe("Text\n");
  });

  test("a read-only document takes none", async () => {
    await open("a", "Text\n");
    await send({ type: "setEditable", editable: false });
    await command("heading1");
    expect(await changes()).toEqual([]);
  });

  test("the state says what the toolbar needs", async () => {
    await open("a", "- One\n- Two\n");
    await command("heading2");
    await command("undo");
    const states = sent.filter((m) => m.type === "state").map((m) => m.state);
    expect(states[0]).toMatchObject({ docId: "a", block: "bulletList", canUndo: false });
    expect(states.some((s) => s.block === "heading2" && s.canUndo)).toBe(true);
    expect(states.at(-1)).toMatchObject({ block: "bulletList", canRedo: true, canOutdent: true });
  });
});

test("what is not a message is refused with an error", async () => {
  window.dispatchEvent(new MessageEvent("message", { data: "{}" }));
  expect(sent.at(-1)?.type).toBe("error");
});
