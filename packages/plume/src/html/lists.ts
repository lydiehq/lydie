// Lists that arrive as something else: Word writes each item as a paragraph with its level in the
// style, Word on the web as a list of its own with the level in an attribute. Both become nested
// lists before the reader sees them.
import type { HTMLElement, HTMLNode } from "./parse";

type Item = { level: number; ordered: boolean; start: number | null; children: HTMLNode[] };

const isElement = (node: HTMLNode): node is HTMLElement => typeof node !== "string";
const isBlank = (node: HTMLNode) => typeof node === "string" && !node.trim();
const textOf = (node: HTMLNode): string =>
  isElement(node) ? node.children.map(textOf).join("") : node;

function nested(items: readonly Item[]): HTMLElement[] {
  const roots: HTMLElement[] = [];
  // The open list of each level, outermost first.
  const open: { level: number; list: HTMLElement }[] = [];
  for (const { level, ordered, start, children } of items) {
    while (open.length && open[open.length - 1]!.level > level) open.pop();
    let top = open[open.length - 1];
    const tag = ordered ? "ol" : "ul";
    if (!top || top.level < level || top.list.tag !== tag) {
      if (top?.level === level) open.pop();
      const list: HTMLElement = { tag, attrs: {}, children: [] };
      if (start !== null && start !== 1) list.attrs.start = String(start);
      const outer = open[open.length - 1]?.list.children.at(-1);
      if (outer && isElement(outer)) outer.children.push(list);
      else roots.push(list);
      top = { level, list };
      open.push(top);
    }
    top.list.children.push({ tag: "li", attrs: {}, children });
  }
  return roots;
}

const LEVEL = /mso-list:[^;]*\blevel(\d+)/i;
const MARKER = /mso-list:\s*ignore/i;

function wordItem(node: HTMLNode): Item | null {
  if (!isElement(node) || !/^(p|h\d|div)$/.test(node.tag)) return null;
  const level = LEVEL.exec(node.attrs.style ?? "");
  if (!level) return null;
  let marker = "";
  const strip = (nodes: HTMLNode[]): HTMLNode[] =>
    nodes.flatMap((child): HTMLNode[] => {
      if (!isElement(child)) return [child];
      if (MARKER.test(child.attrs.style ?? "")) {
        marker += textOf(child).trim();
        return [];
      }
      return [{ ...child, children: strip(child.children) }];
    });
  const children = strip(node.children);
  const ordered = /^\(?(\d+|[a-z]{1,5})[.)]/i.exec(marker);
  const start = ordered && /^\d+$/.test(ordered[1]!) ? Number(ordered[1]) : null;
  return { level: Number(level[1]), ordered: ordered !== null, start, children };
}

function webItems(node: HTMLNode): Item[] | null {
  if (!isElement(node)) return null;
  if (node.tag === "div") {
    const held = node.children.filter((child) => !isBlank(child));
    return held.length === 1 ? webItems(held[0]!) : null;
  }
  if (node.tag !== "ul" && node.tag !== "ol") return null;
  const items: Item[] = [];
  for (const child of node.children) {
    if (isBlank(child)) continue;
    const level = isElement(child) ? Number(child.attrs["data-aria-level"]) : 0;
    if (!isElement(child) || !level) return null;
    const start = Number(node.attrs.start);
    items.push({
      level,
      ordered: node.tag === "ol",
      start: Number.isInteger(start) ? start : null,
      children: child.children,
    });
  }
  return items.length ? items : null;
}

// The tree with those lists made; the tree itself when it has none.
export function withLists(element: HTMLElement): HTMLElement {
  const out: HTMLNode[] = [];
  let items: Item[] = [];
  let changed = false;
  const flush = () => {
    if (items.length) out.push(...nested(items));
    items = [];
  };
  for (const node of element.children) {
    const word = wordItem(node);
    const found = word ? [word] : webItems(node);
    if (found) {
      items.push(...found);
      changed = true;
      continue;
    }
    if (items.length && isBlank(node)) continue;
    flush();
    const inner = isElement(node) ? withLists(node) : node;
    if (inner !== node) changed = true;
    out.push(inner);
  }
  flush();
  return changed ? { ...element, children: out } : element;
}
