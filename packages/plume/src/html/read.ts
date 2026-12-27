import { Fragment, Mark, Slice } from "prosemirror-model";
import type { Node as PMNode, NodeType, Schema } from "prosemirror-model";

import { isTable } from "../grid";
import { asOneLine } from "../lines";
import { namesOf } from "../names";
import type { MarkRole, Names, NodeRole } from "../names";
import { withLists } from "./lists";
import { readOwn } from "./own";
import type { Own } from "./own";
import { parseHTMLTree } from "./parse";
import type { HTMLElement, HTMLNode } from "./parse";

const BLOCK = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "body",
  "center",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "html",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

const LISTS = new Set(["ul", "ol"]);

const hasBlock = (node: HTMLNode): boolean =>
  typeof node !== "string" && (BLOCK.has(node.tag) || node.children.some(hasBlock));

// "[ ] " or "[x] " at the start of an item: how Notion copies a to-do.
const TO_DO = /^\s*\[( |x|X|)\]\s+/;

// Pictures the pasteboard names but no one else can load.
const UNREACHABLE = /^\s*(data|file|blob|cid|webkit-fake-url|about):/i;

const classes = (element: HTMLElement) => (element.attrs.class ?? "").split(/\s+/);

function style(element: HTMLElement): Record<string, string> {
  const found: Record<string, string> = {};
  for (const part of (element.attrs.style ?? "").split(";")) {
    const colon = part.indexOf(":");
    if (colon > 0) {
      found[part.slice(0, colon).trim().toLowerCase()] = part
        .slice(colon + 1)
        .trim()
        .toLowerCase();
    }
  }
  return found;
}

function textOf(node: HTMLNode): string {
  if (typeof node === "string") return node;
  if (node.tag === "br") return "\n";
  return node.children.map(textOf).join("");
}

const safeHref = (href: string) => !/^\s*(javascript|vbscript|data):/i.test(href);

// `spaces`: the source keeps runs of spaces (`white-space: pre` or `pre-wrap` on something
// around), though not line breaks, as ProseMirror's parser reads it.
type Context = {
  schema: Schema;
  names: Names;
  marks: readonly Mark[];
  pre: boolean;
  spaces: boolean;
};

// Builds the inline content of one textblock, collapsing whitespace as a browser lays it out.
class Line {
  nodes: PMNode[] = [];
  // What ended before the line's current run: runs of inline content and the blocks between.
  private before: (PMNode | PMNode[])[] = [];
  private space = true;

  constructor(
    private schema: Schema,
    private names: Names,
  ) {}

  text(value: string, marks: readonly Mark[], pre: boolean, spaces = false) {
    let text = pre
      ? value
      : spaces
        ? value.replace(/\r\n?|\n/g, " ")
        : value.replace(/[ \t\n\r\f]+/g, " ");
    if (!pre && !spaces && this.space) text = text.replace(/^ /, "");
    if (!text) return;
    this.space = !pre && text.endsWith(" ");
    this.nodes.push(this.schema.text(text, marks));
  }

  atom(node: PMNode, breaks = false) {
    this.nodes.push(node);
    this.space = breaks;
  }

  // A block in the middle of a line (an image, where images are blocks): the line goes on after
  // it as another of the same kind, as ProseMirror's parser splits it.
  block(node: PMNode) {
    this.before = [...this.pieces(), node];
    this.nodes = [];
    this.space = true;
  }

  // The line in order: inline content for a textblock each, and blocks as they are.
  pieces(open = false): (PMNode | PMNode[])[] {
    const content = this.empty ? [] : this.finish(open);
    return content.length ? [...this.before, content] : this.before;
  }

  // A line of nothing but spaces and breaks is no line (Apple Notes' `<div><br></div>`).
  private get empty() {
    return this.nodes.every(
      (node) => (node.isText && !node.text!.trim()) || this.names.is(node, "lineBreak"),
    );
  }

  // `open`: the line ends the slice, which goes on into the line it is pasted into, so a space
  // at its end stays (as ProseMirror's parser keeps it at an open end).
  private finish(open: boolean): PMNode[] {
    const nodes = this.nodes;
    while (nodes.length && this.names.is(nodes[nodes.length - 1], "lineBreak")) nodes.pop();
    const last = nodes[nodes.length - 1];
    if (!open && last?.isText && last.text!.endsWith(" ")) {
      const text = last.text!.replace(/ +$/, "");
      if (text) nodes[nodes.length - 1] = last.type.schema.text(text, last.marks);
      else nodes.pop();
    }
    return nodes;
  }
}

function marksFor(element: HTMLElement, context: Context): readonly Mark[] {
  const { schema, names } = context;
  let marks = context.marks;
  const add = (role: MarkRole, attrs?: Record<string, unknown>) => {
    const type = names.mark(schema, role);
    if (type) marks = type.create(attrs).addToSet(marks);
  };
  const remove = (role: MarkRole) => {
    const type = names.mark(schema, role);
    if (type) marks = type.removeFromSet(marks);
  };
  const css = style(element);
  const weight = css["font-weight"];
  const heavy = weight === "bold" || weight === "bolder" || Number(weight) >= 600;
  const light =
    weight === "normal" || weight === "lighter" || (Number(weight) > 0 && Number(weight) < 600);
  switch (element.tag) {
    case "b":
    case "strong":
      if (!light) add("bold");
      break;
    case "i":
    case "em":
      if (css["font-style"] !== "normal") add("italic");
      break;
    case "s":
    case "del":
    case "strike":
      add("strike");
      break;
    case "code":
    case "kbd":
    case "samp":
      if (!context.pre) add("code");
      break;
    case "mark":
      add("highlight");
      break;
    case "u":
    case "ins":
      add("underline");
      break;
    case "a": {
      const href = element.attrs.href;
      if (href && safeHref(href)) add("link", { href });
      break;
    }
  }
  // Google Docs puts every format in a span's style.
  if (heavy) add("bold");
  else if (light && element.tag === "span") remove("bold");
  if (css["font-style"] === "italic") add("italic");
  const decoration = `${css["text-decoration"] ?? ""} ${css["text-decoration-line"] ?? ""}`;
  if (decoration.includes("line-through")) add("strike");
  if (decoration.includes("underline") && element.tag !== "a") add("underline");
  return marks;
}

// Content a node type takes, made to fit: blocks it does not take are replaced by what they
// hold, a textblock by a paragraph. Null when nothing fits.
function fit(type: NodeType, attrs: Record<string, unknown> | null, blocks: PMNode[]) {
  const content = Fragment.from(blocks);
  if (type.validContent(content)) return type.create(attrs, content);
  const made = type.createAndFill(attrs, Fragment.from(flatten(type, blocks)));
  const paragraph = type.contentMatch.defaultType;
  if (made || !paragraph?.isTextblock) return made;
  // A cell of Markdown's holds one paragraph: several lines of text go on it with breaks.
  const line = asOneLine(content, type.schema);
  return type.createAndFill(
    attrs,
    paragraph.validContent(line) ? paragraph.create(null, line) : null,
  );
}

function flatten(type: NodeType, blocks: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  const paragraph = namesOf(type.schema).type(type.schema, "paragraph");
  for (const block of blocks) {
    if (
      type.contentMatch.matchType(block.type) ||
      type.validContent(Fragment.from([...out, block]))
    ) {
      out.push(block);
    } else if (block.isTextblock && paragraph && block.type !== paragraph) {
      out.push(paragraph.create(null, block.content));
    } else if (!block.isLeaf && !block.isTextblock) {
      out.push(...flatten(type, childrenOf(block)));
    } else out.push(block);
  }
  return out;
}

const childrenOf = (node: PMNode) => {
  const children: PMNode[] = [];
  node.forEach((child) => children.push(child));
  return children;
};

function checkboxOf(element: HTMLElement): boolean | null {
  // Google Docs' checklists, and the web editor's own.
  const said =
    element.attrs.role === "checkbox"
      ? element.attrs["aria-checked"]
      : element.attrs["data-type"] === "taskItem"
        ? element.attrs["data-checked"]
        : undefined;
  if (said !== undefined) return said === "true";
  for (const child of element.children) {
    if (typeof child === "string") {
      const toDo = TO_DO.exec(child);
      if (toDo) return toDo[1]!.toLowerCase() === "x";
      if (child.trim()) return null;
      continue;
    }
    if (child.tag === "input" && (child.attrs.type ?? "").toLowerCase() === "checkbox") {
      return "checked" in child.attrs;
    }
    // Notion's export: <div class="checkbox checkbox-on">.
    if (classes(child).includes("checkbox")) return classes(child).includes("checkbox-on");
    if (BLOCK.has(child.tag) && child.tag !== "p" && child.tag !== "div") return null;
    const inner = checkboxOf(child);
    if (inner !== null) return inner;
    if (textOf(child).trim()) return null;
  }
  return null;
}

function withoutCheckbox(nodes: HTMLNode[]): HTMLNode[] {
  let started = false;
  return nodes.flatMap((node): HTMLNode[] => {
    if (typeof node === "string") {
      const text = started ? node : node.replace(TO_DO, "");
      started ||= node.trim() !== "";
      return [text];
    }
    if (node.tag === "input" || classes(node).includes("checkbox")) return [];
    if (node.tag === "img" && node.attrs["aria-roledescription"] === "checkbox") return [];
    if (started || LISTS.has(node.tag)) return [node];
    started = textOf(node).trim() !== "";
    return [{ ...node, children: withoutCheckbox(node.children) }];
  });
}

function codeLanguage(pre: HTMLElement, parent: HTMLElement | null): string | null {
  const from = (element: HTMLElement | null | undefined) => {
    for (const name of element ? classes(element) : []) {
      const match = /^(?:language|lang|highlight-source)-(.+)$/.exec(name);
      if (match) return match[1]!;
    }
    return element?.attrs["data-language"] ?? element?.attrs.lang ?? null;
  };
  const code = pre.children.find(
    (child): child is HTMLElement => typeof child !== "string" && child.tag === "code",
  );
  return from(code) ?? from(pre) ?? from(parent);
}

class Reader {
  constructor(
    private schema: Schema,
    private names: Names,
  ) {}

  private node(role: NodeRole) {
    return this.names.type(this.schema, role);
  }

  // `nodes` as blocks: inline runs between blocks become paragraphs.
  blocks(
    nodes: HTMLNode[],
    context: Context,
    parent: HTMLElement | null = null,
    open = false,
  ): PMNode[] {
    const out: PMNode[] = [];
    let line = new Line(this.schema, this.names);
    const flush = (last = false) => {
      const paragraph = this.node("paragraph");
      for (const piece of line.pieces(last && open)) {
        if (!Array.isArray(piece)) out.push(piece);
        else if (paragraph) out.push(paragraph.create(null, piece));
      }
      line = new Line(this.schema, this.names);
    };
    for (const node of nodes) {
      const own = typeof node === "string" ? null : readOwn(node, this.schema, this.names);
      if (own && !own.type.isInline) {
        flush();
        const made = this.own(own, context);
        if (made) out.push(made);
        continue;
      }
      if (typeof node === "string" || !hasBlock(node)) {
        this.inline(node, context, line);
        continue;
      }
      flush();
      const inner = this.inside(node, context);
      const end = open && node === nodes[nodes.length - 1];
      if (BLOCK.has(node.tag))
        out.push(...this.block(node, { ...inner, marks: context.marks }, parent));
      else out.push(...this.blocks(node.children, inner, node, end));
    }
    flush(true);
    return out;
  }

  private inside(element: HTMLElement, context: Context): Context {
    const space = style(element)["white-space"];
    return {
      ...context,
      marks: marksFor(element, context),
      spaces: space ? space.startsWith("pre") : context.spaces,
    };
  }

  private own({ type, attrs, content, text }: Own, context: Context): PMNode | null {
    if (type.isLeaf) {
      return type.create(attrs);
    }
    if (type.isTextblock || type.isInline)
      return type.create(attrs, text ? this.schema.text(text) : null);
    const plain = { ...context, marks: Mark.none };
    return fit(type, attrs, this.blocks(content.children, plain, content));
  }

  private inline(node: HTMLNode, context: Context, line: Line) {
    if (typeof node === "string") {
      line.text(node, context.marks, context.pre, context.spaces);
      return;
    }
    const own = readOwn(node, this.schema, this.names);
    if (own?.type.isInline) {
      const made = this.own(own, context);
      if (made) line.atom(made.mark(context.marks));
      return;
    }
    if (node.tag === "br") {
      const hardBreak = this.node("lineBreak");
      if (hardBreak) line.atom(hardBreak.create(), true);
      else line.text("\n", context.marks, false);
      return;
    }
    if (node.tag === "img") {
      const image = this.image(node);
      if (image?.isInline)
        line.atom(image.mark(context.marks.filter((mark) => image.type.allowsMarkType(mark.type))));
      else if (image) line.block(image);
      else if (node.attrs.alt && !UNREACHABLE.test(node.attrs.src ?? ""))
        line.text(node.attrs.alt, context.marks, false);
      return;
    }
    if (node.tag === "input") return;
    // Safari's and Notes' way of keeping a plain space at an edge.
    if (classes(node).includes("Apple-converted-space")) {
      line.text(" ", context.marks, false, true);
      return;
    }
    const inner = this.inside(node, context);
    for (const child of node.children) this.inline(child, inner, line);
  }

  private image(element: HTMLElement): PMNode | null {
    const type = this.node("image");
    const src = element.attrs.src;
    if (!type || !src || !safeHref(src) || UNREACHABLE.test(src)) return null;
    // An emoji drawn as a picture is its character (Slack, WordPress, X).
    if ("data-stringify-emoji" in element.attrs || classes(element).includes("emoji")) return null;
    return type.create({ src, alt: element.attrs.alt || null, title: element.attrs.title || null });
  }

  private textblock(
    role: NodeRole,
    attrs: Record<string, unknown> | null,
    element: HTMLElement,
    context: Context,
  ): PMNode[] {
    const own = this.node(role);
    const type = own ?? this.node("paragraph");
    if (!type) return [];
    const line = new Line(this.schema, this.names);
    for (const child of element.children) this.inline(child, context, line);
    return line
      .pieces()
      .map((piece) => (Array.isArray(piece) ? type.create(own ? attrs : null, piece) : piece));
  }

  private block(element: HTMLElement, context: Context, parent: HTMLElement | null): PMNode[] {
    const { tag } = element;
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) return this.textblock("heading", { level: Number(heading[1]) }, element, context);
    // Word's title style; its headings are headings.
    if (tag === "p" && classes(element).includes("MsoTitle"))
      return this.textblock("heading", { level: 1 }, element, context);
    if (tag === "p" || tag === "dt" || tag === "summary" || tag === "figcaption") {
      return this.textblock("paragraph", null, element, context);
    }
    if (tag === "hr") {
      const rule = this.node("rule");
      return rule ? [rule.create()] : [];
    }
    if (tag === "pre") return this.code(element, parent);
    if (tag === "blockquote") return this.wrap("quote", null, element, context);
    if (LISTS.has(tag)) return this.list(element, context);
    if (tag === "table") return this.table(element, context);
    return this.blocks(element.children, context, element);
  }

  private wrap(
    role: NodeRole,
    attrs: Record<string, unknown> | null,
    element: HTMLElement,
    context: Context,
  ) {
    const blocks = this.blocks(element.children, context, element);
    const type = this.node(role);
    const made = type && blocks.length ? fit(type, attrs, blocks) : null;
    return made ? [made] : blocks;
  }

  private code(pre: HTMLElement, parent: HTMLElement | null): PMNode[] {
    const text = textOf(pre).replace(/^\n/, "").replace(/\n$/, "");
    const type = this.node("codeBlock");
    if (type) {
      const language = codeLanguage(pre, parent);
      return [type.create({ language }, text ? this.schema.text(text) : null)];
    }
    const paragraph = this.node("paragraph");
    if (!paragraph) return [];
    return text
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => paragraph.create(null, this.schema.text(line)));
  }

  private list(element: HTMLElement, context: Context): PMNode[] {
    const items: { checked: boolean | null; blocks: PMNode[] }[] = [];
    // What is in a list and in no item: one item for all that follow one another.
    let stray = false;
    const add = (blocks: PMNode[]) => {
      if (stray) items.at(-1)!.blocks.push(...blocks);
      else items.push({ checked: null, blocks });
      stray = true;
    };
    for (const child of element.children) {
      if (typeof child === "string") {
        if (child.trim()) add(this.blocks([child], context));
        continue;
      }
      // Google Docs nests a list beside the item it belongs to.
      if (LISTS.has(child.tag) && items.length) {
        items[items.length - 1]!.blocks.push(...this.list(child, context));
        continue;
      }
      if (child.tag !== "li") {
        add(this.blocks([child], context, element));
        continue;
      }
      stray = false;
      const checked = checkboxOf(child);
      const children = checked === null ? child.children : withoutCheckbox(child.children);
      items.push({ checked, blocks: this.blocks(children, context, child) });
    }
    const tasks =
      items.some((item) => item.checked !== null) ||
      classes(element).includes("contains-task-list") ||
      classes(element).includes("to-do-list");
    const [listRole, itemRole] = (
      tasks
        ? ["taskList", "taskItem"]
        : element.tag === "ol"
          ? ["orderedList", "listItem"]
          : ["bulletList", "listItem"]
    ) as [NodeRole, NodeRole];
    const listType = this.node(listRole);
    const itemType = this.node(itemRole);
    if (!listType || !itemType) return items.flatMap((item) => item.blocks);
    const made: PMNode[] = [];
    for (const item of items) {
      const attrs = tasks ? { checked: item.checked === true } : null;
      const node = fit(itemType, attrs, item.blocks.length ? item.blocks : []);
      if (node) made.push(node);
    }
    if (!made.length) return [];
    const start = Number(element.attrs.start);
    const attrs = listRole === "orderedList" && Number.isInteger(start) ? { start } : null;
    const list = fit(listType, attrs, made);
    return list ? [list] : items.flatMap((item) => item.blocks);
  }

  private table(element: HTMLElement, context: Context): PMNode[] {
    const rows: HTMLElement[] = [];
    const collect = (node: HTMLElement) => {
      for (const child of node.children) {
        if (typeof child === "string") continue;
        if (child.tag === "tr") rows.push(child);
        else if (child.tag === "thead" || child.tag === "tbody" || child.tag === "tfoot")
          collect(child);
      }
    };
    collect(element);
    const table = this.node("table");
    const row = this.node("tableRow");
    const header = this.node("tableHeader");
    const cell = this.node("tableCell");
    const cellsOf = (tr: HTMLElement) =>
      tr.children.filter(
        (child): child is HTMLElement =>
          typeof child !== "string" && (child.tag === "td" || child.tag === "th"),
      );
    if (!table || !row || !cell) {
      return rows.flatMap((tr) =>
        cellsOf(tr).flatMap((td) => this.blocks(td.children, context, td)),
      );
    }
    const made: PMNode[] = [];
    for (const tr of rows) {
      const cells: PMNode[] = [];
      for (const td of cellsOf(tr)) {
        const type = td.tag === "th" && header ? header : cell;
        const css = style(td);
        const align = td.attrs.align ?? css["text-align"] ?? null;
        const attrs: Record<string, unknown> = {};
        if ("colspan" in type.spec.attrs! && Number(td.attrs.colspan) > 1)
          attrs.colspan = Number(td.attrs.colspan);
        if ("rowspan" in type.spec.attrs! && Number(td.attrs.rowspan) > 1)
          attrs.rowspan = Number(td.attrs.rowspan);
        const widths = (td.attrs.colwidth ?? "").split(",").map(Number);
        if ("colwidth" in type.spec.attrs! && widths.every((width) => width > 0))
          attrs.colwidth = widths;
        if ("align" in type.spec.attrs! && ["left", "center", "right"].includes(align ?? ""))
          attrs.align = align;
        const made = fit(type, attrs, this.blocks(td.children, this.inside(td, context), td));
        if (made) cells.push(made);
      }
      const line = fit(row, null, cells);
      if (line) made.push(line);
    }
    const node = made.length ? fit(table, null, made) : null;
    return node ? [node] : [];
  }
}

// What other apps put on the pasteboard as HTML, as content of `schema`, by the roles of its nodes
// and marks and the elements a definition gives the others, open at both ends as ProseMirror opens a parsed slice.
export function readHTML(html: string, schema: Schema, names = namesOf(schema)): Slice {
  const tree = withItemsInLists(withLists(parseHTMLTree(html)));
  const context = { schema, names, marks: Mark.none, pre: false, spaces: false };
  const blocks = new Reader(schema, names).blocks(tree.children, context, null, true);
  if (!blocks.length) return Slice.empty;
  const content = Fragment.from(blocks);
  const { openStart, openEnd } = Slice.maxOpen(content);
  return new Slice(
    content,
    Math.min(openStart, untilTable(content, "firstChild")),
    Math.min(openEnd, untilTable(content, "lastChild")),
  );
}

// How deep a side may be open: a table (or whatever is `isolating`) is pasted whole, or what is
// after the caret would go into its last cell.
function untilTable(content: Fragment, side: "firstChild" | "lastChild"): number {
  let depth = 0;
  for (let node = content[side]; node && !node.type.spec.isolating && !isTable(node); depth++)
    node = node[side];
  return depth;
}

// Items without their list, as a browser may copy some of a list's.
function withItemsInLists(tree: HTMLElement): HTMLElement {
  const isItem = (node: HTMLNode) => typeof node !== "string" && node.tag === "li";
  const items = tree.children.filter(isItem);
  const rest = tree.children.filter((node) => !isItem(node));
  if (items.length < 2 || rest.some((node) => typeof node !== "string" || node.trim())) return tree;
  return { ...tree, children: [{ tag: "ul", attrs: {}, children: items }] };
}
