import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { NodeSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { useLayoutEffect } from "react";
import * as Y from "yjs";

import { dragBlocks } from "../extensions/block-drag";
import { loadGrammars } from "../extensions/code-highlight";
import { dragHandlePointerKey } from "./drag-handle-pointer";
import { LydieEditor } from "./LydieEditor";

afterEach(() => cleanup());

const content: JSONContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
    {
      type: "callout",
      attrs: { kind: "note", title: null, fold: null },
      content: [{ type: "paragraph" }],
    },
    { type: "rawBlock", attrs: { source: "<b>raw</b>" } },
    { type: "codeBlock", attrs: { language: "ts" }, content: [{ type: "text", text: "let a" }] },
  ],
};

describe("<LydieEditor>", () => {
  it("mounts with content and node views", async () => {
    const { container } = render(<LydieEditor content={content} aria-label="Doc" />);
    const root = container.querySelector(".ProseMirror");
    expect(root?.textContent).toContain("Hello");
    expect(root?.getAttribute("aria-label")).toBe("Doc");
    await waitFor(() => {
      expect(container.querySelector('[data-type="callout"] input')).not.toBeNull();
      expect(container.querySelector('[data-type="raw-block"] textarea')).not.toBeNull();
    });
  });

  it("shows an inline raw source over several lines in a textarea, newlines kept", async () => {
    const source = '<Shot\n  src="a.png"\n/>';
    const { container } = render(
      <LydieEditor
        content={{
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "rawInline", attrs: { source } }] },
            { type: "paragraph", content: [{ type: "rawInline", attrs: { source: "<x>" } }] },
          ],
        }}
      />,
    );
    await waitFor(() => {
      const textarea = container.querySelector<HTMLTextAreaElement>(
        '[data-type="raw-inline"] textarea',
      );
      expect(textarea?.value).toBe(source);
      expect(container.querySelector('[data-type="raw-inline"] input')).not.toBeNull();
    });
  });

  it("a raw block's source is edited in its field, and follows changes from outside", async () => {
    let editor: Editor | undefined;
    const { container } = render(<LydieEditor content={content} onCreate={(e) => (editor = e)} />);
    await waitFor(() => expect(editor).toBeDefined());
    const field = container.querySelector<HTMLTextAreaElement>('[data-type="raw-block"] textarea')!;
    const source = () =>
      (editor!.getJSON() as JSONContent).content?.find((n) => n.type === "rawBlock")?.attrs?.source;
    act(() => {
      field.value = "<i>raw</i>";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(source()).toBe("<i>raw</i>");
    act(() => {
      editor!.commands.undo();
    });
    expect(source()).toBe("<b>raw</b>");
    expect(field.value).toBe("<b>raw</b>");
  });

  it("the initial content is not an edit: nothing to undo, no update", async () => {
    let editor: Editor | undefined;
    const updates: JSONContent[] = [];
    render(
      <LydieEditor
        content={content}
        onCreate={(e) => (editor = e)}
        onUpdate={(json) => updates.push(json)}
      />,
    );
    await waitFor(() => expect(editor).toBeDefined());
    expect(editor!.state.doc.textContent).toContain("Hello");
    expect(editor!.can().undo()).toBe(false);
    expect(updates).toEqual([]);
    expect(editor!.state.selection.from).toBe(1);
  });

  it("emits JSON on update and exposes the editor", async () => {
    let editor: Editor | undefined;
    const updates: JSONContent[] = [];
    render(
      <LydieEditor
        content={content}
        onCreate={(e) => (editor = e)}
        onUpdate={(json) => updates.push(json)}
      />,
    );
    await waitFor(() => expect(editor).toBeDefined());
    act(() => {
      editor!.commands.insertContentAt(1, "Oh ");
    });
    expect(updates.at(-1)?.content?.[0]?.content?.[0]?.text).toBe("Oh Hello");
  });

  it("callouts: the title and the fold are attributes", async () => {
    let editor: Editor | undefined;
    const folding: JSONContent = {
      type: "doc",
      content: [
        {
          type: "callout",
          attrs: { kind: "tip", title: null, fold: "open" },
          content: [{ type: "paragraph", content: [{ type: "text", text: "Inside" }] }],
        },
      ],
    };
    const { container } = render(<LydieEditor content={folding} onCreate={(e) => (editor = e)} />);
    await waitFor(() => expect(editor).toBeDefined());
    const callout = () => (editor!.getJSON() as JSONContent).content?.[0];
    const title = container.querySelector<HTMLInputElement>('input[aria-label="Callout title"]')!;
    expect(title.placeholder).toBe("Tip");
    act(() => {
      title.value = "Remember";
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(callout()?.attrs?.title).toBe("Remember");
    const toggle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse callout"]',
    )!;
    act(() => toggle.click());
    expect(callout()?.attrs?.fold).toBe("closed");
    expect(container.querySelector('[data-type="callout"]')?.getAttribute("data-folded")).toBe(
      "true",
    );
    expect(toggle.getAttribute("aria-label")).toBe("Expand callout");
    // Outside changes show in the field.
    act(() => {
      editor!.commands.command(({ tr }) => {
        tr.setNodeMarkup(0, undefined, { ...callout()!.attrs, title: "Changed" });
        return true;
      });
    });
    expect(title.value).toBe("Changed");
  });

  it("code blocks: highlighted, with a language picker that sets the language", async () => {
    await loadGrammars();
    let editor: Editor | undefined;
    const { container } = render(<LydieEditor content={content} onCreate={(e) => (editor = e)} />);
    await waitFor(() => expect(editor).toBeDefined());
    // The toolbar mounts once the block is first hovered.
    act(() => {
      container
        .querySelector("pre")!
        .closest('[class~="group/code"]')!
        .dispatchEvent(new Event("pointerenter"));
    });
    const select = await waitFor(() => {
      const found = container.querySelector<HTMLSelectElement>(
        'select[aria-label="Code language"]',
      );
      expect(found?.value).toBe("ts");
      return found!;
    });
    expect(container.querySelector("pre code")?.textContent).toBe("let a");
    expect(container.querySelector("pre code [class*=hljs-]")).not.toBeNull();
    act(() => {
      select.value = "python";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const block = () =>
      (editor!.getJSON() as JSONContent).content?.find((n) => n.type === "codeBlock");
    expect(block()?.attrs?.language).toBe("python");
    await waitFor(() => expect(select.value).toBe("python"));
  });

  it("a code block's copy button copies its text as it is now, not as it was drawn", async () => {
    const writeText = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    let editor: Editor | undefined;
    const { container } = render(<LydieEditor content={content} onCreate={(e) => (editor = e)} />);
    await waitFor(() => expect(editor).toBeDefined());
    // The caret in the block mounts its toolbar.
    act(() => {
      let end = 0;
      editor!.state.doc.forEach((node, offset) => {
        if (node.type.name === "codeBlock") end = offset + node.nodeSize - 1;
      });
      editor!.commands.setTextSelection(end);
      editor!.commands.insertContent(" = 2");
    });
    const button = await waitFor(() => {
      const found = [...container.querySelectorAll("button")].find((b) => b.textContent === "Copy");
      expect(found).toBeDefined();
      return found!;
    });
    act(() => button.click());
    expect(writeText).toHaveBeenCalledWith("let a = 2");
    writeText.mockRestore();
  });

  it("applies new content from props but not its own echoes", async () => {
    let editor: Editor | undefined;
    const next: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Replaced" }] }],
    };
    const { rerender, container } = render(
      <LydieEditor content={content} onCreate={(e) => (editor = e)} />,
    );
    await waitFor(() => expect(editor).toBeDefined());
    rerender(<LydieEditor content={next} onCreate={(e) => (editor = e)} />);
    await waitFor(() =>
      expect(container.querySelector(".ProseMirror")?.textContent).toBe("Replaced"),
    );
  });

  it("an outside change keeps the selection, the history and the blocks it did not touch", async () => {
    let editor: Editor | undefined;
    const doc = (texts: string[]): JSONContent => ({
      type: "doc",
      content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
    });
    const { rerender } = render(
      <LydieEditor content={doc(["One", "Two", "Three"])} onCreate={(e) => (editor = e)} />,
    );
    await waitFor(() => expect(editor).toBeDefined());
    act(() => {
      editor!.commands.insertContentAt(4, "!");
      editor!.commands.setTextSelection(3);
    });
    const first = editor!.state.doc.child(0);
    rerender(
      <LydieEditor
        content={doc(["One!", "Two", "Three changed"])}
        onCreate={(e) => (editor = e)}
      />,
    );
    await waitFor(() => expect(editor!.state.doc.child(2).textContent).toBe("Three changed"));
    expect(editor!.state.doc.child(0)).toBe(first);
    expect(editor!.state.selection.from).toBe(3);
    act(() => {
      editor!.commands.undo();
    });
    expect(editor!.state.doc.child(0).textContent).toBe("One");
    expect(editor!.state.doc.child(2).textContent).toBe("Three changed");
  });

  it("the toolbar over a selection goes as its blocks are dragged by the handle", async () => {
    let editor: Editor | undefined;
    const text = (words: string) => ({
      type: "paragraph",
      content: [{ type: "text", text: words }],
    });
    const { container } = render(
      <LydieEditor
        content={{ type: "doc", content: [text("Above"), text("Second"), text("Middle")] }}
        bubbleMenu={() => <div data-testid="toolbar" />}
        onCreate={(e) => (editor = e)}
      />,
    );
    await waitFor(() => expect(editor).toBeDefined());
    const toolbar = () => container.querySelector('[data-testid="toolbar"]');
    act(() => {
      editor!.view.focus();
      editor!.commands.setTextSelection({ from: 1, to: 14 });
    });
    await waitFor(() => expect(toolbar()).not.toBeNull());
    act(() => dragBlocks(editor!.view, { from: 0, to: 15 }));
    expect(toolbar()).toBeNull();
  });

  it("binds to a Yjs document", async () => {
    const ydoc = new Y.Doc();
    let editor: Editor | undefined;
    render(<LydieEditor collab={{ ydoc }} onCreate={(e) => (editor = e)} />);
    await waitFor(() => expect(editor).toBeDefined());
    act(() => {
      editor!.commands.insertContent("synced");
    });
    expect(ydoc.getXmlFragment("default").toJSON()).toContain("synced");
  });
});

describe("block drag handle", () => {
  // happy-dom has no layout: every element is a 600 × 20 box, so TipTap's hit test finds a block,
  // and the test says which one is under the pointer (`posAtCoords`).
  let boxes: { mockRestore: () => void } | undefined;
  afterEach(() => boxes?.mockRestore());

  const blocks: JSONContent = {
    type: "doc",
    content: ["one", "two", "three"].map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  };
  // Where a paragraph's text starts.
  const textOf = (editor: Editor, text: string) => {
    let found = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.textContent === text) found = offset + 1;
    });
    return found;
  };

  // LYD-354: TipTap's handle hides on dragend and, on the drop's doc change, quietly re-targets the
  // block now at the dragged block's old position. It only shows again for a different block, so
  // hovering that one first after a drop left the handle hidden.
  it("shows again after a drop, over the block that took the dragged block's place", async () => {
    boxes = spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 600, 20),
    );
    let editor: Editor | undefined;
    const { container } = render(
      <LydieEditor content={blocks} onCreate={(e) => (editor = e)} dragHandle={<span />} />,
    );
    await waitFor(() => expect(container.querySelector(".drag-handle")).not.toBeNull());
    const handle = container.querySelector<HTMLElement>(".drag-handle")!;
    const view = editor!.view;
    let pointer = textOf(editor!, "one");
    view.posAtCoords = () => ({ pos: pointer, inside: pointer - 1, affinity: 0 });
    const hover = async () => {
      view.dom.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY: 10 }),
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
    };

    await hover();
    await waitFor(() => expect(handle.style.visibility).toBe(""));

    // Drag "one" below "two": the drop moves it, then the handle gets dragend.
    act(() => {
      const one = editor!.state.doc.child(0);
      const tr = editor!.state.tr.delete(0, one.nodeSize);
      tr.insert(tr.doc.child(0).nodeSize, one);
      view.dispatch(tr);
      handle.dispatchEvent(new Event("dragend", { bubbles: true }));
    });
    expect(editor!.state.doc.child(0).textContent).toBe("two");
    expect(handle.style.visibility).toBe("hidden");

    pointer = textOf(editor!, "two");
    await hover();
    await waitFor(() => expect(handle.style.visibility).toBe(""));
  });

  // LYD-651: useEditor destroys its first editor when its effect comes more than a tick after the
  // render (a slow first load) and makes another. The handle's effects, which run first, got the
  // destroyed one, and StrictMode's second run added the pointer plugin twice.
  it("survives an editor useEditor destroyed before its effects ran", async () => {
    const first = render(<LydieEditor content={blocks} dragHandle={<span />} />);
    await waitFor(() => expect(first.container.querySelector(".drag-handle")).not.toBeNull());
    first.unmount();

    // The destruction is useEditor's 1 ms timer; held here and run between commit and effects.
    const held: (() => void)[] = [];
    const realSetTimeout = globalThis.setTimeout;
    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((
      callback: () => void,
      delay?: number,
    ) => {
      if (delay !== 1) return realSetTimeout(callback, delay);
      held.push(callback);
      return 0;
    }) as typeof setTimeout);
    function SlowCommit() {
      useLayoutEffect(() => {
        timers.mockRestore();
        for (const callback of held.splice(0)) callback();
      }, []);
      return null;
    }
    let editor: Editor | undefined;
    const { container } = render(
      <>
        <LydieEditor content={blocks} onCreate={(e) => (editor = e)} dragHandle={<span />} />
        <SlowCommit />
      </>,
      { reactStrictMode: true },
    );
    timers.mockRestore();

    await waitFor(() => expect(container.querySelector(".drag-handle")).not.toBeNull());
    expect(editor?.isDestroyed).toBe(false);
    const pointers = editor!.state.plugins.filter((p) => p.spec.key === dragHandlePointerKey);
    expect(pointers).toHaveLength(1);
  });

  const p = (text: string): JSONContent => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  });
  const li = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
  const ul = (...items: JSONContent[]): JSONContent => ({ type: "bulletList", content: items });
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  type Box = [left: number, top: number, bottom: number];

  // Lays blocks out by `layout` (every other element is a 600 × 20 box at the top); `pointer(x, y)`
  // is the position ProseMirror resolves a point to. A click on the handle opens its block menu,
  // which selects the block the handle is on.
  async function mount(doc: JSONContent, layout: (node: ProseMirrorNode) => Box | undefined) {
    let editor: Editor | undefined;
    const { container } = render(
      <LydieEditor
        content={doc}
        onCreate={(e) => (editor = e)}
        dragHandle={<span />}
        addBlockButton={<span />}
        renderBlockMenu={() => null}
      />,
    );
    await waitFor(() => expect(container.querySelector(".drag-handle")).not.toBeNull());
    const handle = container.querySelector<HTMLElement>(".drag-handle")!;
    const view = editor!.view;
    const placed = new Map<Element, DOMRect>([[handle, new DOMRect(-100, -100, 1, 1)]]);
    view.state.doc.descendants((node, pos) => {
      const box = layout(node);
      const dom = view.nodeDOM(pos);
      if (box && dom instanceof Element) {
        placed.set(dom, new DOMRect(box[0], box[1], 600 - box[0], box[2] - box[1]));
      }
    });
    boxes = spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      return placed.get(this) ?? new DOMRect(0, 0, 600, 20);
    });
    let pointer: (x: number, y: number) => number = () => 0;
    view.posAtCoords = ({ left, top }) => ({ pos: pointer(left, top), inside: -1, affinity: 0 });
    return {
      editor: editor!,
      // Where the textblock reading `text` starts, or the leaf of that type.
      at: (text: string) => {
        let found = -1;
        view.state.doc.descendants((node, pos) => {
          if (found !== -1) return false;
          if (node.isTextblock ? node.textContent === text : node.type.name === text) found = pos;
        });
        return found;
      },
      hover: async (resolve: (x: number, y: number) => number, x = 10, y = 10) => {
        pointer = resolve;
        view.dom.dispatchEvent(
          new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }),
        );
        await frame();
        await frame();
      },
      picked: () => {
        act(() => handle.querySelector<HTMLElement>('[aria-label="Block options"]')!.click());
        const { selection } = editor!.state;
        // The menu locked the handle.
        act(() => view.dispatch(view.state.tr.setMeta("hideDragHandle", true)));
        // A selected table becomes all its cells.
        if (selection instanceof CellSelection) return "table";
        return selection instanceof NodeSelection
          ? `${selection.node.type.name}@${selection.from}`
          : null;
      },
    };
  }

  it("is on a quote or a footnote from its first line, and on the blocks after it", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [
        { type: "blockquote", content: [p("quote line"), p("quote more")] },
        { type: "blockquote", content: [ul(li(p("listed quote")))] },
        { type: "footnoteDefinition", attrs: { label: "1" }, content: [p("note")] },
      ],
    };
    const { at, hover, picked } = await mount(doc, () => undefined);
    for (const [line, block] of [
      ["quote line", "blockquote@0"],
      ["quote more", `paragraph@${at("quote more")}`],
      // The quote, the list, the item, then the line.
      ["listed quote", `blockquote@${at("listed quote") - 3}`],
      ["note", `footnoteDefinition@${at("note") - 1}`],
    ] as const) {
      await hover(() => at(line) + 2);
      expect(picked()).toBe(block);
    }
  });

  it("stays on a table for a list or quote inside a cell", async () => {
    const cell = (...content: JSONContent[]): JSONContent => ({ type: "tableCell", content });
    const doc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell(p("head")), cell(p("head 2"))] },
            {
              type: "tableRow",
              content: [
                cell(ul(li(p("in a list")))),
                cell({ type: "blockquote", content: [p("quoted"), p("quoted more")] }),
              ],
            },
          ],
        },
      ],
    };
    const { at, hover, picked } = await mount(doc, () => undefined);
    for (const line of ["in a list", "quoted", "quoted more"]) {
      await hover(() => at(line) + 2);
      expect(picked()).toBe("table");
    }
  });

  // A nested item is indented past where its handle sits, so the pointer crosses its parent's
  // indent on the way to it.
  it("is on a nested item with the pointer in its parent's indent or the margin", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [p("before"), ul(li(p("fruit"), ul(li(p("apple")))))],
    };
    const { at, hover, picked } = await mount(doc, (node) => {
      const text = node.textContent;
      if (text === "before") return [0, 0, 20];
      if (text === "fruitapple") return [node.type.name === "bulletList" ? 0 : 36, 20, 60];
      if (text === "fruit") return [36, 20, 40];
      if (text === "apple") return [node.type.name === "bulletList" ? 36 : 72, 40, 60];
      return undefined;
    });
    const apple = at("apple");
    // Left of the item's text, over its parent's indent: ProseMirror resolves into its line.
    await hover(() => apple + 2, 50, 50);
    expect(picked()).toBe(`listItem@${apple - 1}`);
    // In the margin, which ProseMirror resolves to between the top-level blocks.
    await hover((x) => (x >= 72 ? apple + 2 : at("before") + 8), -40, 50);
    expect(picked()).toBe(`listItem@${apple - 1}`);
  });

  it("is on a raw block over its lower half too", async () => {
    const doc: JSONContent = {
      type: "doc",
      content: [p("before"), { type: "rawBlock", attrs: { source: "<b>raw</b>" } }, p("after")],
    };
    const { at, hover, picked } = await mount(doc, (node) =>
      node.type.name === "rawBlock"
        ? [0, 20, 60]
        : node.textContent === "after"
          ? [0, 60, 80]
          : undefined,
    );
    const raw = at("rawBlock");
    // ProseMirror resolves a leaf's lower half to the position after it.
    await hover((_x, y) => (y < 40 ? raw : raw + 1), 100, 50);
    expect(picked()).toBe(`rawBlock@${raw}`);
  });

  it("stays on the nested item under the pointer after a change it did not type", async () => {
    const doc: JSONContent = { type: "doc", content: [ul(li(p("fruit"), ul(li(p("apple")))))] };
    const { editor, at, hover, picked } = await mount(doc, () => undefined);
    await hover(() => at("apple") + 2);
    // A collaborator types in the line above.
    act(() => {
      editor.view.dispatch(editor.state.tr.insertText("!", at("fruit") + 1));
    });
    for (let i = 0; i < 3; i++) await frame();
    expect(picked()).toBe(`listItem@${at("apple") - 1}`);
  });

  it("adds a block below the one it is on from its `+`, and above with Alt", async () => {
    const doc: JSONContent = { type: "doc", content: [p("one"), ul(li(p("fruit")))] };
    const { editor, at, hover } = await mount(doc, () => undefined);
    const plus = () => document.querySelector<HTMLElement>('[aria-label="Add block"]')!;
    await hover(() => at("one") + 2);
    act(() => plus().click());
    expect(editor.state.doc.child(1).textContent).toBe("/");

    await hover(() => at("fruit") + 2);
    act(() => {
      plus().dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    });
    const list = editor.state.doc.child(2);
    expect([list.child(0).textContent, list.child(1).textContent]).toEqual(["/", "fruit"]);
  });
});
