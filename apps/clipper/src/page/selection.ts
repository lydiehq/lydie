import { blockLanguage, normaliseCodeBlocks } from "./code.ts";
import { resolveImages } from "./images.ts";
import { resolveLinks } from "./urls.ts";

const BLOCKS =
  "address, article, aside, blockquote, details, div, dl, dt, dd, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, ol, p, pre, section, table, thead, tbody, tfoot, tr, td, th, ul";
// What a range copies without its parent: list items, rows, cells.
const NEEDS_PARENT = "li, dt, dd, tr, td, th, thead, tbody, tfoot";
const OUTERMOST = new Set(["ul", "ol", "dl", "table"]);

// The selection as HTML ("" when nothing is selected), with links and images resolved like the
// article's. Built with DOM operations in a document of its own, never by parsing a string.
export function selectionHtml(doc: Document): string {
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || !selection.toString().trim()) return "";
  const out = doc.implementation.createHTMLDocument("");
  const box = out.createElement("div");
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    if (range.collapsed || !range.toString().trim()) continue;
    box.append(rangeBlock(range, out));
  }
  normaliseCodeBlocks(box);
  resolveLinks(box, doc.baseURI);
  resolveImages(box, doc.baseURI);
  return box.innerHTML;
}

function elementOf(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function rangeBlock(range: Range, out: Document): Node {
  const fragment = out.importNode(range.cloneContents(), true);
  const ancestor = elementOf(range.commonAncestorContainer);
  const children = [...fragment.childNodes].filter(
    (node): node is Element => node.nodeType === Node.ELEMENT_NODE,
  );

  const pre = ancestor?.closest("pre");
  if (pre) {
    const block = out.createElement("pre");
    const code = out.createElement("code");
    const language = blockLanguage(pre);
    if (language) code.className = `language-${language}`;
    code.textContent = fragment.textContent ?? "";
    block.append(code);
    return block;
  }

  // Part of one paragraph or heading: a paragraph of its own (inside inline code, code).
  if (!children.some((el) => el.matches(BLOCKS))) {
    const paragraph = out.createElement("p");
    if (ancestor?.closest("code")) {
      const code = out.createElement("code");
      code.textContent = fragment.textContent ?? "";
      paragraph.append(code);
    } else {
      paragraph.append(fragment);
    }
    return paragraph;
  }

  // List items or table rows: put back the list or table around them.
  if (!children.some((el) => el.matches(NEEDS_PARENT))) return fragment;
  let wrapped: Node = fragment;
  for (let el = ancestor; el && el.localName !== "body"; el = el.parentElement) {
    const shell = out.importNode(el, false) as Element;
    shell.append(wrapped);
    wrapped = shell;
    if (OUTERMOST.has(el.localName)) break;
  }
  return wrapped;
}
