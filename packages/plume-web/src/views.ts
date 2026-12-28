import { caretOutOf } from "@lydie/plume";
import type { BlockDefinition, Preset } from "@lydie/plume";
import { DOMParser } from "prosemirror-model";
import type { Mark, Node as PMNode, Schema } from "prosemirror-model";
import type {
  Decoration,
  EditorView,
  MarkViewConstructor,
  NodeView,
  NodeViewConstructor,
} from "prosemirror-view";

import { closeForCaret, isOpenForCaret } from "./caret-fold";

const BLOCK_TAGS: Record<string, string> = {
  paragraph: "p",
  bulletList: "ul",
  orderedList: "ol",
  taskList: "ul",
  listItem: "li",
  blockquote: "blockquote",
  table: "table",
  tableRow: "tr",
  tableCell: "td",
  tableHeader: "th",
};

const MARK_TAGS: Record<string, string> = {
  bold: "strong",
  italic: "em",
  strike: "s",
  code: "code",
  highlight: "mark",
  link: "a",
};

function element(tag: string, node: PMNode): HTMLElement {
  const dom = document.createElement(tag);
  dom.dataset.type = node.type.name;
  return dom;
}

function atomText(node: PMNode, definition: BlockDefinition | undefined): string {
  if (definition?.tier !== "atom") return node.type.name;
  const shown = definition.view?.(node);
  if (shown?.kind === "pill" || shown?.kind === "text") return shown.text;
  return definition.label?.(node) ?? node.type.name;
}

// Runs the container's event handler `name` on the node this view is for, as a native view's
// tap does.
function send(
  view: EditorView,
  getPos: () => number | undefined,
  definition: BlockDefinition,
  name: string,
) {
  const pos = getPos();
  const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
  const handler = definition.on?.[name];
  if (!handler || pos === undefined || !node) return;
  if (name === "toggle" && closeForCaret(view, pos)) view.dispatch(caretOutOf(view.state.tr, pos));
  else handler({ node, pos, payload: undefined })(view.state, view.dispatch, view);
  view.focus();
}

function button(label: string, className: string, onPress: () => void): HTMLElement {
  const dom = document.createElement("button");
  dom.type = "button";
  dom.className = className;
  dom.textContent = label;
  dom.contentEditable = "false";
  dom.addEventListener("mousedown", (event) => event.preventDefault());
  dom.addEventListener("click", (event) => {
    event.preventDefault();
    onPress();
  });
  return dom;
}

// A container that folds (a closed callout or toggle): the children past `shownWhenFolded` stay
// in the document but are hidden, and a fold row stands for them, as the native views show it.
// One that can fold gets a button to open or close it (its `toggle` event).
function foldable(
  node: PMNode,
  view: EditorView,
  getPos: () => number | undefined,
  definition: Extract<BlockDefinition, { tier: "container" }>,
  decorations: readonly Decoration[],
): NodeView {
  const dom = element(BLOCK_TAGS[node.type.name] ?? "div", node);
  if (node.type.name === "callout") dom.dataset.kind = String(node.attrs.kind ?? "note");
  const forCaret = isOpenForCaret(decorations);
  const folded = !forCaret && definition.folded?.(node) === true;
  const shown = folded ? Math.min(node.childCount, definition.shownWhenFolded?.(node) ?? 0) : 0;
  if (definition.on?.toggle && node.attrs.fold !== null && node.attrs.fold !== undefined) {
    dom.append(
      button(folded ? "▸" : "▾", "plume-fold-toggle", () =>
        send(view, getPos, definition, "toggle"),
      ),
    );
  }
  const contentDOM = dom.appendChild(document.createElement("div"));
  contentDOM.className = "plume-content";
  if (folded) {
    dom.classList.add("plume-folded");
    dom.dataset.shown = String(shown);
    const hidden = node.childCount - shown;
    const label = `${hidden} hidden ${hidden === 1 ? "block" : "blocks"}`;
    const row = dom.appendChild(document.createElement("div"));
    row.className = "plume-fold";
    row.contentEditable = "false";
    row.append(button(label, "plume-unfold", () => send(view, getPos, definition, "unfold")));
  }
  return {
    dom,
    contentDOM,
    update: (next, drawn) => next.sameMarkup(node) && isOpenForCaret(drawn) === forCaret,
    ignoreMutation: (record) => !contentDOM.contains(record.target),
  };
}

// The children of a folded container past the ones it shows.
const FOLD_STYLE = `.plume-folded[data-shown="0"] > .plume-content > *,
.plume-folded[data-shown="1"] > .plume-content > :nth-child(n + 2),
.plume-folded[data-shown="2"] > .plume-content > :nth-child(n + 3) { display: none; }`;

function nodeView(
  node: PMNode,
  view: EditorView,
  getPos: () => number | undefined,
  preset: Preset,
  decorations: readonly Decoration[],
): NodeView {
  const name = node.type.name;
  const definition = preset.definitions.blocks[name];
  // An object in the line whose content is no text of the line (math) is drawn whole too.
  if (node.isLeaf || node.type.spec.atom || (node.isInline && definition?.tier === "atom")) {
    if (name === "hardBreak") return { dom: document.createElement("br") };
    if (name === "horizontalRule") return { dom: element("hr", node) };
    if (name === "image") {
      const image = element("img", node) as HTMLImageElement;
      image.src = String(node.attrs.src ?? "");
      image.alt = String(node.attrs.alt ?? "");
      return { dom: image };
    }
    const dom = element(node.isInline ? "span" : "div", node);
    dom.className = "plume-atom";
    dom.contentEditable = "false";
    dom.textContent = atomText(node, definition);
    return { dom };
  }
  if (name === "heading") {
    const dom = element(`h${Math.min(6, Math.max(1, Number(node.attrs.level) || 1))}`, node);
    return { dom, contentDOM: dom };
  }
  if (name === "codeBlock") {
    const dom = element("pre", node);
    const code = dom.appendChild(document.createElement("code"));
    return { dom, contentDOM: code };
  }
  if (name === "taskItem") {
    const dom = element("li", node);
    dom.dataset.checked = String(node.attrs.checked === true);
    const box = dom.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.checked = node.attrs.checked === true;
    box.contentEditable = "false";
    const toggle = definition?.on?.toggle;
    box.addEventListener("mousedown", (event) => event.preventDefault());
    box.addEventListener("click", (event) => {
      event.preventDefault();
      const pos = getPos();
      const current = pos === undefined ? null : view.state.doc.nodeAt(pos);
      if (toggle && pos !== undefined && current) {
        toggle({ node: current, pos, payload: undefined })(view.state, view.dispatch, view);
      }
    });
    const contentDOM = dom.appendChild(document.createElement("div"));
    return { dom, contentDOM, ignoreMutation: (record) => record.target === box };
  }
  if (definition?.tier === "container" && (definition.folded || definition.on?.toggle)) {
    return foldable(node, view, getPos, definition, decorations);
  }
  const dom = element(BLOCK_TAGS[name] ?? (node.isInline ? "span" : "div"), node);
  if (name === "orderedList" && node.attrs.start !== 1)
    dom.setAttribute("start", String(node.attrs.start));
  if (name === "callout") dom.dataset.kind = String(node.attrs.kind ?? "note");
  if (name === "table") {
    const body = dom.appendChild(document.createElement("tbody"));
    return { dom, contentDOM: body };
  }
  return { dom, contentDOM: dom };
}

// Plain DOM for the nodes and marks a schema gives no toDOM, as Plume's schemas are headless.
// A real editor brings its own; these are for tests, the demo and a first try.
export function plainViews(
  schema: Schema,
  preset: Preset,
): {
  nodeViews: Record<string, NodeViewConstructor>;
  markViews: Record<string, MarkViewConstructor>;
  domParser: DOMParser;
} {
  if (typeof document !== "undefined" && !document.querySelector("style[data-plume-folds]")) {
    const style = document.createElement("style");
    style.dataset.plumeFolds = "";
    style.textContent = FOLD_STYLE;
    document.head.append(style);
  }
  const nodeViews: Record<string, NodeViewConstructor> = {};
  for (const [name, type] of Object.entries(schema.nodes)) {
    if (type.spec.toDOM || type.isText || type === schema.topNodeType) continue;
    nodeViews[name] = (node, view, getPos, decorations) =>
      nodeView(node, view, getPos, preset, decorations);
  }
  const markViews: Record<string, MarkViewConstructor> = {};
  const rules = [...DOMParser.fromSchema(schema).rules];
  for (const [name, type] of Object.entries(schema.marks)) {
    if (type.spec.toDOM) continue;
    markViews[name] = (mark: Mark) => {
      const dom = document.createElement(MARK_TAGS[name] ?? "span");
      dom.dataset.mark = name;
      if (name === "link") dom.setAttribute("href", String(mark.attrs.href ?? ""));
      dom.dataset.attrs = JSON.stringify(mark.attrs);
      return { dom };
    };
    // prosemirror-view reads what the browser changed through the schema's rules, which has none.
    rules.push({
      tag: `[data-mark="${name}"]`,
      mark: name,
      getAttrs: (dom) => JSON.parse(dom.dataset.attrs ?? "null"),
    });
  }
  return { nodeViews, markViews, domParser: new DOMParser(schema, rules) };
}
