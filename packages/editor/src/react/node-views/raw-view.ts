import type { NodeViewRenderer } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

import type { RawAttrs } from "../../extensions/raw";

const sourceOf = (node: ProseMirrorNode) => (node.attrs as RawAttrs).source;

// Markdown the editor cannot represent, shown as its source so it can still be edited. The source
// lives in an attribute; typing in the field updates it. A plain node view, like the callout's:
// an MDX or HTML file is mostly these.
function rawView(inline: boolean): NodeViewRenderer {
  return ({ editor, node: initial, getPos }) => {
    let node = initial;
    // An input would drop the line breaks of a source over several lines (an MDX tag spread over
    // lines is one inline raw node) and save it without them, so those get a textarea that wraps.
    const multiline = !inline || sourceOf(node).includes("\n");
    const box = document.createElement(inline ? "span" : "div");
    box.dataset.type = inline ? "raw-inline" : "raw-block";
    if (inline && multiline) box.dataset.multiline = "";
    // A block's box sits inside the text column, which its outer element takes.
    let dom = box;
    if (!inline) {
      dom = document.createElement("div");
      dom.className = "node-rawBlock";
      dom.append(box);
      const label = document.createElement("div");
      label.className = "mb-1 font-sans text-xs font-medium text-gray-500 select-none";
      label.textContent = "Markdown source";
      box.append(label);
    }
    const field = document.createElement(multiline ? "textarea" : "input");
    field.setAttribute("aria-label", "Markdown source");
    field.spellcheck = false;
    if (field instanceof HTMLInputElement) {
      field.className =
        "bg-transparent font-[inherit] text-[length:inherit] text-inherit outline-none";
    }
    box.append(field);
    const show = () => {
      const source = sourceOf(node);
      if (field.value !== source) field.value = source;
      field.readOnly = !editor.isEditable;
      if (field instanceof HTMLInputElement) field.size = Math.max(source.length, 1);
      else if (inline) field.rows = source.split("\n").length;
    };
    show();
    field.addEventListener("input", () => {
      const pos = getPos();
      if (typeof pos !== "number") return;
      editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "source", field.value));
    });
    return {
      dom,
      update(next) {
        if (next.type !== node.type) return false;
        // An inline source that gains or loses a line break needs the other kind of field.
        if (inline && sourceOf(next).includes("\n") !== multiline) return false;
        node = next;
        show();
        return true;
      },
      stopEvent: (event) => field.contains(event.target as Node),
      ignoreMutation: () => true,
    };
  };
}

export const rawBlockView = rawView(false);
export const rawInlineView = rawView(true);
