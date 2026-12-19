import type { BlockDefinition, Preset } from "@lydie/plume";
import type { Mark, Node as PMNode, Schema } from "prosemirror-model";
import type {
  EditorView,
  MarkViewConstructor,
  NodeView,
  NodeViewConstructor,
} from "prosemirror-view";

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

function nodeView(
  node: PMNode,
  view: EditorView,
  getPos: () => number | undefined,
  preset: Preset,
): NodeView {
  const name = node.type.name;
  const definition = preset.definitions.blocks[name];
  if (node.isLeaf || node.type.spec.atom) {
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
} {
  const nodeViews: Record<string, NodeViewConstructor> = {};
  for (const [name, type] of Object.entries(schema.nodes)) {
    if (type.spec.toDOM || type.isText || type === schema.topNodeType) continue;
    nodeViews[name] = (node, view, getPos) => nodeView(node, view, getPos, preset);
  }
  const markViews: Record<string, MarkViewConstructor> = {};
  for (const [name, type] of Object.entries(schema.marks)) {
    if (type.spec.toDOM) continue;
    markViews[name] = (mark: Mark) => {
      const dom = document.createElement(MARK_TAGS[name] ?? "span");
      dom.dataset.mark = name;
      if (name === "link") dom.setAttribute("href", String(mark.attrs.href ?? ""));
      return { dom };
    };
  }
  return { nodeViews, markViews };
}
