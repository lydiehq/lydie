import { afterEach, describe, expect, it } from "bun:test";

import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { Editor, JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import * as Y from "yjs";

import { embeddedEditorIn, hostOf, leaveEmbedded } from "../extensions/embed-navigation";
import { embeddableRange } from "../extensions/embed-range";
import type { EmbedRenderProps } from "./context";
import { LydieEditor } from "./LydieEditor";

afterEach(() => cleanup());

const p = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const embed = (target: string): JSONContent => ({ type: "embed", attrs: { target } });

// A page whose embeds draw an editor of their own, as the app's synced blocks do.
async function mount(content: JSONContent[]) {
  let outer: Editor | null = null;
  const inner: Editor[] = [];
  let props: EmbedRenderProps | null = null;
  render(
    <LydieEditor
      content={{ type: "doc", content }}
      onCreate={(e) => (outer = e)}
      renderEmbed={(embedProps) => {
        props = embedProps;
        return (
          <LydieEditor
            content={{ type: "doc", content: [p("inner one"), p("inner two")] }}
            onCreate={(e) => inner.push(e)}
          />
        );
      }}
    />,
  );
  const embeds = content.some((block) => block.type === "embed");
  await waitFor(() => {
    expect(outer).not.toBeNull();
    if (embeds) expect(inner.length).toBeGreaterThan(0);
  });
  return { outer: outer as unknown as Editor, inner: inner.at(-1)!, props: () => props! };
}

function pasteText(target: HTMLElement, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
  target.dispatchEvent(event);
}

describe("an editor drawn inside an embed", () => {
  it("finds the page's editor and its embed, and is found from it", async () => {
    const { outer, inner } = await mount([p("before"), embed("Shared"), p("after")]);
    const at = hostOf(inner);
    expect(at?.host).toBe(outer);
    expect(outer.state.doc.nodeAt(at!.pos)?.type.name).toBe("embed");
    expect(embeddedEditorIn(outer.view.nodeDOM(at!.pos))).toBe(inner);
    expect(hostOf(outer)).toBeNull();
  });

  it("keeps its paste to itself", async () => {
    const { outer, inner } = await mount([p("before"), embed("Shared"), p("after")]);
    const before = outer.getJSON();
    inner.commands.setTextSelection(inner.state.doc.content.size - 1);
    pasteText(inner.view.dom, "pasted");
    expect(inner.getText()).toContain("pasted");
    expect(outer.getJSON()).toEqual(before);
  });

  it("leaves before or after the embed, or selects it", async () => {
    const { outer, inner } = await mount([p("before"), embed("Shared"), p("after")]);
    const { pos } = hostOf(inner)!;
    expect(leaveEmbedded(inner, "before")).toBe(true);
    expect(outer.state.selection.$head.parent.textContent).toBe("before");
    expect(leaveEmbedded(inner, "after")).toBe(true);
    expect(outer.state.selection.$head.parent.textContent).toBe("after");
    expect(leaveEmbedded(inner, "select")).toBe(true);
    expect(outer.state.selection).toBeInstanceOf(NodeSelection);
    expect(outer.state.selection.from).toBe(pos);
  });

  it("Enter on the selected embed goes into its editor", async () => {
    const { outer, inner } = await mount([p("before"), embed("Shared"), p("after")]);
    const { pos } = hostOf(inner)!;
    inner.commands.setTextSelection(inner.state.doc.content.size - 1);
    outer.view.dispatch(outer.state.tr.setSelection(NodeSelection.create(outer.state.doc, pos)));
    outer.view.someProp("handleKeyDown", (f) =>
      f(outer.view, new KeyboardEvent("keydown", { key: "Enter" })),
    );
    expect(inner.state.selection.from).toBe(1);
  });

  it("replaceWith puts blocks in place of the embed as one edit", async () => {
    const { outer, props } = await mount([p("before"), embed("Shared"), p("after")]);
    expect(props().editable).toBe(true);
    props().replaceWith([p("one"), p("two")]);
    const texts: string[] = [];
    outer.state.doc.forEach((node) => texts.push(node.textContent));
    expect(texts).toEqual(["before", "one", "two", "after"]);
  });
});

describe("a synced block on a collaborative page", () => {
  it("changes together with the page's own editor on the same document", async () => {
    const ydoc = new Y.Doc();
    let page: Editor | undefined;
    const inner: Editor[] = [];
    render(
      <>
        <LydieEditor collab={{ ydoc }} onCreate={(e) => (page = e)} />
        <LydieEditor
          content={{ type: "doc", content: [p("host"), embed("Shared")] }}
          renderEmbed={() => <LydieEditor collab={{ ydoc }} onCreate={(e) => inner.push(e)} />}
        />
      </>,
    );
    await waitFor(() => {
      expect(page).toBeDefined();
      expect(inner.length).toBeGreaterThan(0);
    });
    const copy = inner.at(-1)!;
    act(() => {
      copy.commands.setContent({
        type: "doc",
        content: [
          {
            type: "taskList",
            content: [{ type: "taskItem", attrs: { checked: false }, content: [p("Water")] }],
          },
        ],
      });
    });
    await waitFor(() => expect(page!.getText()).toContain("Water"));
    // A tick in the page's editor shows in the synced block.
    act(() => {
      let at = -1;
      page!.state.doc.descendants((node, pos) => {
        if (node.type.name === "taskItem") at = pos;
      });
      page!.view.dispatch(page!.state.tr.setNodeAttribute(at, "checked", true));
    });
    await waitFor(() => {
      let checked = false;
      copy.state.doc.descendants((node) => {
        if (node.type.name === "taskItem") checked = node.attrs.checked === true;
      });
      expect(checked).toBe(true);
    });
  });
});

describe("embeddableRange", () => {
  it("widens a list item to its list, and takes a selection's blocks", async () => {
    const { outer } = await mount([
      p("a"),
      { type: "bulletList", content: [{ type: "listItem", content: [p("item")] }] },
      p("b"),
    ]);
    const doc = outer.state.doc;
    let item = 0;
    doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.textContent === "item") item = pos + 1;
    });
    outer.commands.setTextSelection(item);
    const list = doc.child(1);
    const listFrom = doc.child(0).nodeSize;
    expect(embeddableRange(outer.state)).toEqual({ from: listFrom, to: listFrom + list.nodeSize });
    outer.commands.setTextSelection({ from: 1, to: doc.content.size - 1 });
    const range = embeddableRange(outer.state)!;
    expect(range.from).toBe(0);
    expect(range.to).toBeGreaterThanOrEqual(listFrom + list.nodeSize + doc.child(2).nodeSize);
  });
});
