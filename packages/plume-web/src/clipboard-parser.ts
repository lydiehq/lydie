// HTML from another app as prosemirror-model reads it, with the spaces at its edges as the phone has
// them (`readHTML` in @lydie/plume/html): one after a copied phrase stays, or it would run into the
// word it is pasted before, and one that would begin a line goes.
import { DOMParser, Fragment, Slice } from "prosemirror-model";
import type { ParseOptions } from "prosemirror-model";

const INLINE =
  /^(a|abbr|acronym|b|bdi|bdo|big|cite|code|del|dfn|em|font|i|img|ins|kbd|label|mark|meta|output|q|ruby|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var)$/i;
const SPACE = /^[ \t\r\n\f]+/;

const isInline = (node: Node) =>
  node.nodeType === 3 || (node.nodeType === 1 && INLINE.test(node.nodeName));

// Stands for the space at the end while the parser reads, which drops every other there.
const KEPT = "\uE000";
const BLOCKS = "p,div,li,table,blockquote,pre,hr,h1,h2,h3,h4,h5,h6";

function lastText(node: Node): Text | null {
  if (node.nodeType === 3) return node.nodeValue ? (node as Text) : null;
  for (let child = node.lastChild; child; child = child.previousSibling) {
    const text = lastText(child);
    if (text) return text;
  }
  return null;
}

// The text node that ends what was copied in a space, when no block ends after it.
function spaceAtEnd(root: Node): Text | null {
  let found: Text | null = null;
  for (let node = root.lastChild; node; node = node.previousSibling) {
    if (node.nodeType === 8) {
      // Windows puts line ends after what was copied.
      if (node.nodeValue === "EndFragment") found = null;
      continue;
    }
    if (!isInline(node)) return null;
    if (node.nodeType === 1 && (node as Element).querySelector(BLOCKS))
      return found ? null : spaceAtEnd(node);
    const text = node.textContent ?? "";
    // A picture ends the text. A space alone counts when there is text before it.
    if (!text && node.nodeName === "IMG") return null;
    if (!found && /[ \t\r\n\f]$/.test(text)) found = lastText(node);
    if (/\S/.test(text)) return found;
  }
  return null;
}

// The text after a block, or after a picture that is one, begins a line.
function trimAfterBlocks(root: Node, pictures: boolean) {
  const { ownerDocument } = root;
  for (const block of (root as Element).querySelectorAll(pictures ? `img,${BLOCKS}` : BLOCKS)) {
    const walk = ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Node = block;
    while (last.lastChild) last = last.lastChild;
    walk.currentNode = last;
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      const around = text.parentElement;
      if (around?.closest("pre") || /pre/.test(around?.style.whiteSpace ?? "")) break;
      text.nodeValue = text.nodeValue!.replace(SPACE, "");
      if (text.nodeValue) break;
    }
  }
}

// `content` with its last text, however deep, ending in a space for `KEPT`.
function withSpace(content: Fragment): Fragment {
  const last = content.lastChild;
  if (!last) return content;
  if (!last.isText)
    return content.replaceChild(content.childCount - 1, last.copy(withSpace(last.content)));
  const text = last.text!.replace(KEPT, " ");
  return content
    .cut(0, content.size - last.nodeSize)
    .append(Fragment.from(last.type.schema.text(text, last.marks)));
}

export const clipboardParser = {
  parseSlice(dom: Node, options: ParseOptions = {}): Slice {
    const { schema } = options.context!.doc.type;
    const parser = DOMParser.fromSchema(schema);
    if (options.preserveWhitespace) return parser.parseSlice(dom, options);
    trimAfterBlocks(dom, schema.nodes.image?.isBlock === true);
    const space = spaceAtEnd(dom);
    if (!space) return parser.parseSlice(dom, options);
    space.data = space.data.replace(/[ \t\r\n\f]+$/, KEPT);
    const { content, openStart, openEnd } = parser.parseSlice(dom, options);
    return new Slice(withSpace(content), openStart, openEnd);
  },
};
