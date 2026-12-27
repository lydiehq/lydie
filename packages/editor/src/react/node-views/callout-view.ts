import { closeForCaret, isOpenForCaret } from "@lydie/plume-web";
import type { NodeViewRenderer } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";

import { calloutLabel } from "../../extensions/callout";
import type { CalloutAttrs } from "../../extensions/callout";
import { TOGGLE_KIND } from "../../extensions/turn-into";

// MingCute "information" and "right" glyphs (Apache-2.0, as in @lydie/ui's icons), inlined so the
// editor needs no icon package.
const LINE: Record<string, string> = {
  fill: "none",
  stroke: "currentColor",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "stroke-width": "2",
};
const INFO_PATH: Record<string, string> = {
  ...LINE,
  d: "M12 8h.002M11 11h1v6h.5m8.5-5a9 9 0 1 1-18 0 9 9 0 0 1 18 0",
};
const CHEVRON_PATH: Record<string, string> = { ...LINE, d: "M9.343 6.343 15 12l-5.657 5.657" };

const SVG = "http://www.w3.org/2000/svg";
function icon(path: Record<string, string>, className: string) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  const p = document.createElementNS(SVG, "path");
  for (const [name, value] of Object.entries(path)) p.setAttribute(name, value);
  svg.append(p);
  return svg;
}

// A Notion toggle (a callout of kind "toggle", see turn-into.ts): a chevron beside its first block,
// the line, and the blocks under it indented, hidden while closed. An open toggle with nothing
// under its line offers to add a block, as Notion's "Empty toggle".
const toggleView: NodeViewRenderer = ({ editor, node: initial, getPos }) => {
  let node = initial;
  const dom = document.createElement("div");
  dom.dataset.type = "callout";
  dom.dataset.kind = TOGGLE_KIND;
  dom.dataset.toggle = "";
  const fold = document.createElement("button");
  fold.type = "button";
  fold.contentEditable = "false";
  fold.dataset.toggleButton = "";
  const chevron = icon(CHEVRON_PATH, "size-[1em] transition-transform");
  fold.append(chevron);
  const content = document.createElement("div");
  content.dataset.calloutContent = "";
  const empty = document.createElement("button");
  empty.type = "button";
  empty.contentEditable = "false";
  empty.dataset.toggleEmpty = "";
  empty.textContent = "Empty toggle. Click to add a block inside.";
  dom.append(fold, content, empty);

  // A mousedown would move ProseMirror's selection to the button first.
  fold.addEventListener("mousedown", (event) => event.preventDefault());
  empty.addEventListener("mousedown", (event) => event.preventDefault());
  fold.addEventListener("click", () => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const folded = (node.attrs as CalloutAttrs).fold === "closed";
    editor.commands.setFold(pos, folded ? "open" : "closed");
  });
  empty.addEventListener("click", () => {
    const pos = getPos();
    if (typeof pos !== "number" || !editor.isEditable) return;
    const at = pos + node.nodeSize - 1;
    editor
      .chain()
      .insertContentAt(at, { type: "paragraph" })
      .setTextSelection(at + 1)
      .focus()
      .run();
  });

  const render = (next: ProseMirrorNode) => {
    const attrs = next.attrs as CalloutAttrs;
    const folded = attrs.fold === "closed";
    dom.dataset.folded = String(folded);
    // The chevron is as tall as the line, whatever the line is (a heading is taller).
    const first = next.firstChild;
    dom.dataset.toggleLine = first?.type.name === "heading" ? `h${String(first.attrs.level)}` : "p";
    dom.dataset.toggleBare = String(next.childCount === 1);
    fold.setAttribute("aria-label", folded ? "Open toggle" : "Close toggle");
    fold.setAttribute("aria-expanded", String(!folded));
    chevron.classList.toggle("rotate-90", !folded);
    empty.hidden = !editor.isEditable;
  };
  render(node);

  return {
    dom,
    contentDOM: content,
    update(next) {
      // A callout that stops being a toggle gets the callout view.
      if (next.type !== node.type || (next.attrs as CalloutAttrs).kind !== TOGGLE_KIND) {
        return false;
      }
      node = next;
      render(next);
      return true;
    },
    stopEvent: (event) =>
      fold.contains(event.target as Node) || empty.contains(event.target as Node),
    ignoreMutation: (mutation) =>
      mutation.type !== "selection" && !content.contains(mutation.target),
  };
};

// The caret in what a fold hides has nowhere to be drawn and its keys do nothing: it goes on after
// the callout, or before it when nothing follows.
function caretOutOf(tr: Transaction, pos: number): Transaction {
  const node = tr.doc.nodeAt(pos);
  const end = pos + (node?.nodeSize ?? 0);
  const { from, to } = tr.selection;
  if (to <= pos || from >= end || (from <= pos && to >= end)) return tr;
  const outside =
    Selection.findFrom(tr.doc.resolve(end), 1, true) ??
    Selection.findFrom(tr.doc.resolve(pos), -1, true);
  return outside ? tr.setSelection(outside) : tr;
}

// A callout: a title row (icon, editable title, fold toggle) over the editable content. A plain
// ProseMirror node view, not a React one: TipTap's React node views move their content element in a
// ref callback that reads the DOM selection, which forces a layout per block on open.
export const calloutView: NodeViewRenderer = (props) => {
  if ((props.node.attrs as CalloutAttrs).kind === TOGGLE_KIND) return toggleView(props);
  const { editor, node: initial, getPos } = props;
  let node = initial;
  let forCaret = isOpenForCaret(props.decorations);
  const isFolded = () => !forCaret && (node.attrs as CalloutAttrs).fold === "closed";
  const dom = document.createElement("div");
  dom.dataset.type = "callout";
  const header = document.createElement("div");
  header.dataset.calloutTitle = "";
  header.contentEditable = "false";
  const title = document.createElement("input");
  title.setAttribute("aria-label", "Callout title");
  title.className = "min-w-0 flex-1 bg-transparent outline-none placeholder:text-current";
  const fold = document.createElement("button");
  fold.type = "button";
  fold.className = "rounded p-[0.125em] text-gray-500 hover:bg-gray-950/5";
  const chevron = icon(CHEVRON_PATH, "size-[0.875em] transition-transform");
  fold.append(chevron);
  const content = document.createElement("div");
  content.dataset.calloutContent = "";
  header.append(icon(INFO_PATH, "size-[1em] shrink-0"), title, fold);
  dom.append(header, content);

  const setAttrs = (patch: Partial<CalloutAttrs>) => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor.view.dispatch(
      editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...patch }),
    );
  };
  title.addEventListener("input", () => setAttrs({ title: title.value || null }));
  // The focus stays in the text, so the keys go on working after a fold.
  fold.addEventListener("mousedown", (event) => event.preventDefault());
  fold.addEventListener("click", () => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const { view } = editor;
    if (closeForCaret(view, pos)) view.dispatch(caretOutOf(view.state.tr, pos));
    else if (isFolded()) setAttrs({ fold: "open" });
    else {
      const tr = view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, fold: "closed" });
      view.dispatch(caretOutOf(tr, pos));
    }
  });

  const render = (next: ProseMirrorNode) => {
    const attrs = next.attrs as CalloutAttrs;
    const folded = isFolded();
    dom.dataset.kind = attrs.kind;
    dom.dataset.folded = String(folded);
    title.placeholder = calloutLabel({ kind: attrs.kind, title: null });
    title.readOnly = !editor.isEditable;
    // Typing in the field already shows the new value; do not move its caret.
    if (title.value !== (attrs.title ?? "")) title.value = attrs.title ?? "";
    fold.hidden = !attrs.fold;
    fold.setAttribute("aria-label", folded ? "Expand callout" : "Collapse callout");
    fold.setAttribute("aria-expanded", String(!folded));
    chevron.classList.toggle("rotate-90", !folded);
  };
  render(node);

  return {
    dom,
    contentDOM: content,
    update(next, decorations) {
      if (next.type !== node.type || (next.attrs as CalloutAttrs).kind === TOGGLE_KIND) {
        return false;
      }
      node = next;
      forCaret = isOpenForCaret(decorations);
      render(next);
      return true;
    },
    // The title row is ours: ProseMirror leaves its events and mutations alone.
    stopEvent: (event) => header.contains(event.target as Node),
    ignoreMutation: (mutation) =>
      mutation.type !== "selection" && !content.contains(mutation.target),
  };
};
