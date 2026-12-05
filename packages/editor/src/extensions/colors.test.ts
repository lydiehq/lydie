import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { parse, serialize } from "@lydie/markdown";
import { Editor, isMacOS } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";

import { backgroundColorActions, lastColorAction, textColorActions } from "../formatting";
import { parseHtml } from "../html";
import { getLastColor, setLastColor } from "./colors";
import { createLydieExtensions } from "./index";

let editor: Editor | undefined;

beforeEach(() => setLastColor(null));
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  setLastColor(null);
});

// "hello world" with "world" selected.
function createEditor() {
  editor = new Editor({
    extensions: createLydieExtensions(),
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hello world" }] }],
    },
  });
  const { state } = editor;
  editor.view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, 7, 12)));
  return editor;
}

const markdown = (target: Editor) => serialize(target.getJSON()).trimEnd();

function pressModShiftH(target: Editor) {
  const mac = isMacOS();
  // A shifted letter is looked up by its keyCode (prosemirror-keymap).
  const event = new KeyboardEvent("keydown", {
    key: "H",
    keyCode: 72,
    shiftKey: true,
    metaKey: mac,
    ctrlKey: !mac,
  });
  target.view.someProp("handleKeyDown", (f) => f(target.view, event));
}

function html(source: string): JSONContent {
  const container = document.createElement("div");
  container.innerHTML = source;
  return parseHtml(container);
}

const marksOf = (doc: JSONContent) =>
  (doc.content?.[0]?.content ?? []).map((n) => [
    n.text,
    (n.marks ?? []).map((m) => `${m.type}:${String(m.attrs?.color ?? null)}`).join(","),
  ]);

describe("colour commands", () => {
  it("sets and clears a text colour", () => {
    const target = createEditor();
    target.commands.applyColor({ kind: "text", color: "red" });
    expect(markdown(target)).toBe('hello <span style="color: red">world</span>');
    target.commands.applyColor({ kind: "text", color: null });
    expect(markdown(target)).toBe("hello world");
  });

  it("writes each highlight colour in its form; yellow is the plain highlight", () => {
    const target = createEditor();
    const written: Record<string, string> = {};
    for (const action of backgroundColorActions) {
      action.run(target);
      written[action.color ?? "default"] = markdown(target);
    }
    expect(written).toEqual({
      default: "hello world",
      gray: 'hello <mark style="background-color: gray">world</mark>',
      brown: 'hello <mark style="background-color: brown">world</mark>',
      orange: "hello ==🟠world==",
      yellow: "hello ==world==",
      green: "hello ==🟢world==",
      blue: "hello ==🔵world==",
      purple: "hello ==🟣world==",
      pink: 'hello <mark style="background-color: pink">world</mark>',
      red: "hello ==🔴world==",
    });
  });

  it("keeps a text colour and a highlight together", () => {
    const target = createEditor();
    target.commands.applyColor({ kind: "text", color: "red" });
    target.commands.applyColor({ kind: "background", color: "blue" });
    expect(markdown(target)).toBe('hello <span style="color: red">==🔵world==</span>');
  });

  it("marks the current colour active, yellow also for ==🟡x==", () => {
    const target = createEditor();
    textColorActions.find((a) => a.color === "green")!.run(target);
    expect(textColorActions.filter((a) => a.isActive(target)).map((a) => a.id)).toEqual([
      "text-green",
    ]);
    expect(backgroundColorActions.filter((a) => a.isActive(target)).map((a) => a.id)).toEqual([
      "background-default",
    ]);
    target.commands.setContent(parse("hello ==🟡world==").doc.toJSON());
    target.commands.setTextSelection({ from: 7, to: 12 });
    expect(backgroundColorActions.filter((a) => a.isActive(target)).map((a) => a.id)).toEqual([
      "background-yellow",
    ]);
  });

  it("Mod-Shift-H toggles the plain highlight until a colour is used, then the last colour", () => {
    const target = createEditor();
    pressModShiftH(target);
    expect(markdown(target)).toBe("hello ==world==");
    pressModShiftH(target);
    expect(markdown(target)).toBe("hello world");

    target.commands.applyColor({ kind: "text", color: "purple" });
    target.commands.applyColor({ kind: "text", color: null });
    expect(getLastColor()).toEqual({ kind: "text", color: "purple" });
    expect(lastColorAction()?.id).toBe("text-purple");
    pressModShiftH(target);
    expect(markdown(target)).toBe('hello <span style="color: purple">world</span>');
    pressModShiftH(target);
    expect(markdown(target)).toBe("hello world");
  });

  it("remembers the last colour in localStorage", () => {
    setLastColor({ kind: "background", color: "pink" });
    expect(JSON.parse(localStorage.getItem("lydie:last-color") ?? "null")).toEqual({
      kind: "background",
      color: "pink",
    });
  });
});

describe("pasting coloured HTML", () => {
  it("reads Lydie's own markup", () => {
    expect(
      marksOf(
        html(
          '<p><span data-text-color="red">a</span><mark data-color="pink">b</mark><mark>c</mark></p>',
        ),
      ),
    ).toEqual([
      ["a", "textColor:red"],
      ["b", "highlight:pink"],
      ["c", "highlight:null"],
    ]);
  });

  it("reads Notion's export classes", () => {
    expect(
      marksOf(
        html(
          '<p><mark class="highlight-red">a</mark><mark class="highlight-blue_background">b</mark><mark class="highlight-default">c</mark></p>',
        ),
      ),
    ).toEqual([
      ["a", "textColor:red"],
      ["b", "highlight:blue"],
      ["c", "highlight:null"],
    ]);
  });

  it("reads named CSS colours, as the Markdown's own tags and Obsidian write them", () => {
    expect(
      marksOf(
        html(
          '<p><span style="color: brown">a</span><mark style="background-color: gray">b</mark><span style="background-color: green">c</span><font color="orange">d</font></p>',
        ),
      ),
    ).toEqual([
      ["a", "textColor:brown"],
      ["b", "highlight:gray"],
      ["c", "highlight:green"],
      ["d", "textColor:orange"],
    ]);
  });

  it("reads a yellow highlight as the plain one", () => {
    expect(
      marksOf(
        html(
          '<p><mark data-color="yellow">a</mark><span style="background-color: yellow">b</span></p>',
        ),
      ),
    ).toEqual([["ab", "highlight:null"]]);
  });

  it("drops colours Markdown cannot hold", () => {
    expect(
      marksOf(
        html(
          '<p><span style="color: #123456">a</span><span style="background-color: teal">b</span></p>',
        ),
      ),
    ).toEqual([["ab", ""]]);
  });

  it("round-trips through its own HTML", () => {
    const target = createEditor();
    target.commands.applyColor({ kind: "text", color: "red" });
    target.commands.applyColor({ kind: "background", color: "brown" });
    expect(target.getHTML()).toBe(
      '<p>hello <mark data-color="brown"><span data-text-color="red">world</span></mark></p>',
    );
    expect(marksOf(html(target.getHTML()))).toEqual([
      ["hello ", ""],
      ["world", "highlight:brown,textColor:red"],
    ]);
  });
});
