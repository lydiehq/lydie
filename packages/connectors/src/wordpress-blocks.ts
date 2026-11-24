import { getLydieSchema } from "@lydie/editor/schema";
import { importDoc, parse, serialize } from "@lydie/markdown";
import { Window } from "happy-dom";
import { DOMParser } from "prosemirror-model";

// WordPress post content ⇄ Lydie Markdown, one top-level block at a time. Pure, like render-kit.
//
// HTML is read the way the editor reads a paste (its schema's parse rules), after turning the
// markup Lydie publishes (share-page callouts, math, task lists; Gutenberg columns) back into the
// editor's. A block Markdown cannot hold (an embed, a gallery, a dynamic or plugin block, a Custom
// HTML block with a form or an iframe) becomes a ```wordpress fence holding its markup as it is,
// so it stays visible and in its place. Updates keep the post's own markup for every block the
// document did not change (rebaseBlocks), so what Markdown cannot say survives an edit elsewhere.

// The language of the fences that hold a WordPress block as it is.
export const OPAQUE_LANGUAGE = "wordpress";

export type WpBlock = {
  // `core/paragraph`, `jetpack/slideshow`; null for HTML outside any block (classic content).
  name: string | null;
  // The block as the post has it, comment delimiters included.
  raw: string;
  // The block's HTML without its delimiters.
  html: string;
};

// --- Splitting ---------------------------------------------------------------------------------

// Gutenberg's block delimiter, as WordPress's own parser reads it: `<!-- wp:name {json} -->`,
// `<!-- /wp:name -->`, `<!-- wp:name /-->`; names without a namespace are core's.
const DELIMITER =
  /<!--\s+(\/)?wp:([a-z][a-z0-9_-]*\/)?([a-z][a-z0-9_-]*)\s+(\{[\s\S]*?\}\s+)?(\/)?-->/g;

// The top-level blocks of a post's raw content. Content without delimiters (the classic editor)
// is split into its top-level elements after WordPress's paragraph rule (wpautop).
export function splitBlocks(content: string): WpBlock[] {
  const blocks: WpBlock[] = [];
  let depth = 0;
  let start = 0;
  let open: { name: string; at: number; innerAt: number } | null = null;
  let freeformFrom = 0;
  for (const match of content.matchAll(DELIMITER)) {
    const at = match.index;
    const end = at + match[0].length;
    const name = `${match[2] ?? "core/"}${match[3]!}`;
    const closer = match[1] === "/";
    const selfClosing = match[5] === "/";
    if (depth === 0 && !closer) {
      blocks.push(...freeform(content.slice(freeformFrom, at)));
      if (selfClosing) {
        blocks.push({ name, raw: content.slice(at, end), html: "" });
        freeformFrom = end;
        continue;
      }
      open = { name, at, innerAt: end };
      start = at;
      depth = 1;
      continue;
    }
    if (selfClosing) continue;
    if (closer) {
      depth--;
      if (depth === 0 && open) {
        blocks.push({
          name: open.name,
          raw: content.slice(start, end),
          html: content.slice(open.innerAt, at),
        });
        open = null;
        freeformFrom = end;
      }
      // A stray closer: WordPress ignores it, and so does this.
      if (depth < 0) depth = 0;
    } else {
      depth++;
    }
  }
  // An unclosed block runs to the end, as in WordPress.
  if (open) {
    blocks.push({ name: open.name, raw: content.slice(start), html: content.slice(open.innerAt) });
  } else {
    blocks.push(...freeform(content.slice(freeformFrom)));
  }
  return blocks;
}

const BLOCK_TAGS =
  "address|article|aside|blockquote|caption|col|colgroup|dd|details|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|li|map|math|menu|nav|ol|p|pre|section|style|summary|table|tbody|td|tfoot|th|thead|tr|ul";
const STARTS_WITH_BLOCK = new RegExp(`^<(?:${BLOCK_TAGS})[\\s/>]`, "i");

// WordPress's wpautop, as far as reading needs it: blank lines separate paragraphs, a single
// newline in one is a line break, and a chunk that starts with a block element is left alone.
export function autop(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) =>
      STARTS_WITH_BLOCK.test(chunk) ? chunk : `<p>${chunk.replace(/\n/g, "<br>\n")}</p>`,
    )
    .join("\n");
}

// Classic HTML, one paragraph (blank-line separated chunk) at a time. A chunk that is one element
// keeps its text as written; one holding several elements is split into them.
function freeform(text: string): WpBlock[] {
  const out: WpBlock[] = [];
  for (const chunk of text.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    if (!chunk.trim()) continue;
    const body = scratch();
    body.innerHTML = autop(chunk);
    const nodes = [...body.childNodes].filter(
      (node) => node.nodeType === 1 || (node.nodeType === 3 && node.textContent?.trim()),
    );
    const htmlOf = (node: (typeof nodes)[number]) =>
      node.nodeType === 1
        ? (node as unknown as { outerHTML: string }).outerHTML
        : `<p>${node.textContent!.trim()}</p>`;
    if (nodes.length === 1) {
      out.push({ name: null, raw: chunk.trim(), html: htmlOf(nodes[0]!) });
      continue;
    }
    for (const node of nodes) {
      const html = htmlOf(node);
      out.push({ name: null, raw: html, html });
    }
  }
  return out;
}

// --- Reading -----------------------------------------------------------------------------------

// Core blocks whose HTML reads as Lydie Markdown. Everything else is kept as it is.
const READABLE = new Set([
  "core/paragraph",
  "core/heading",
  "core/list",
  "core/quote",
  "core/code",
  "core/preformatted",
  "core/separator",
  "core/table",
  "core/image",
  "core/columns",
  "core/html",
]);

// Elements a document has no place for: a block with one of these is kept as it is.
const UNREADABLE =
  "iframe, script, style, object, embed, video, audio, form, select, textarea, button, canvas, noscript, template, input:not([type=checkbox])";

let window: Window | null = null;

// One inert document for reading HTML: no scripts, no loading, no navigation.
function scratch() {
  window ??= new Window({
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
      disableComputedStyleRendering: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
        disableFallbackToSetURL: true,
      },
    },
  });
  return window.document.body;
}

// A fence longer than any run of backticks in the text.
function fence(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}${OPAQUE_LANGUAGE}\n${text}\n${ticks}`;
}

// What a block is in a document: its Markdown, or a ```wordpress fence with its markup.
export function blockToMarkdown(block: WpBlock): string {
  const raw = block.raw.trim();
  if (block.name !== null && !READABLE.has(block.name)) return fence(raw);
  const body = scratch();
  body.innerHTML = block.html;
  if (body.querySelector(UNREADABLE)) return fence(raw);
  // A readable block that reads as nothing (an empty paragraph) held nothing to keep.
  return readBody(body);
}

// A post's content as a document body.
export function contentToMarkdown(content: string): string {
  const parts = splitBlocks(content)
    .map((block) => blockToMarkdown(block).replace(/^\n+|\n+$/g, ""))
    .filter((part) => part.trim() !== "");
  return parts.length ? `${parts.join("\n\n")}\n` : "";
}

// Any HTML as Markdown, the way the editor reads a paste.
export function htmlToMarkdown(html: string): string {
  const body = scratch();
  body.innerHTML = html;
  return readBody(body);
}

type El = {
  tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): Iterable<El>;
  remove(): void;
  replaceWith(...nodes: unknown[]): void;
  prepend(...nodes: unknown[]): void;
  childNodes: Iterable<unknown>;
  ownerDocument: { createElement(tag: string): El };
};

function readBody(body: unknown): string {
  const root = body as El;
  normalise(root);
  const doc = DOMParser.fromSchema(getLydieSchema()).parse(body as never);
  return serialize(importDoc(toMarkdownJson(doc.toJSON() as Json)));
}

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[] };

// The editor's schema differs from Markdown's in two places (as in collab's codec): an image is a
// block there and inline here, and a callout's fold is "open"/"closed" there and "+"/"-" here.
function toMarkdownJson(node: Json, parentInline = false): Json {
  const inline = getLydieSchema().nodes[node.type]?.inlineContent ?? false;
  let out: Json = { ...node };
  if (node.type === "callout" && node.attrs) {
    const fold = node.attrs.fold;
    out.attrs = { ...node.attrs, fold: fold === "open" ? "+" : fold === "closed" ? "-" : null };
  }
  if (node.content) out.content = node.content.map((child) => toMarkdownJson(child, inline));
  if (node.type === "image" && !parentInline) out = { type: "paragraph", content: [out] };
  return out;
}

// The markup Lydie publishes (`@lydie/connectors-sdk`'s html.ts, wordpress.ts) and Gutenberg's layout blocks, as
// the editor's own markup, so they read back as what they were.
function normalise(root: El) {
  for (const callout of root.querySelectorAll('div.callout[data-type="callout"]')) {
    const kind = callout.getAttribute("data-kind") ?? "note";
    const title = callout.querySelector("[data-callout-title]")?.textContent?.trim() ?? "";
    // The rendering shows the kind when there is no title.
    const shown = kind.charAt(0).toUpperCase() + kind.slice(1);
    if (title && title !== shown && !callout.getAttribute("data-title")) {
      callout.setAttribute("data-title", title);
    }
  }
  for (const span of root.querySelectorAll("span.math-inline")) {
    span.setAttribute("data-type", "math-inline");
    const tex = span.textContent ?? "";
    span.textContent = /^\\\(([\s\S]*)\\\)$/.exec(tex)?.[1] ?? tex;
  }
  for (const div of root.querySelectorAll("div.math-block")) {
    div.setAttribute("data-type", "math-block");
    const tex = div.textContent ?? "";
    div.textContent = /^\\\[([\s\S]*)\\\]$/.exec(tex)?.[1] ?? tex;
  }
  for (const list of root.querySelectorAll("ul.task-list"))
    list.setAttribute("data-type", "taskList");
  for (const item of root.querySelectorAll("li.task-item")) {
    item.setAttribute("data-type", "taskItem");
    const box = item.querySelector('input[type="checkbox"]');
    item.setAttribute(
      "data-checked",
      box?.getAttribute("checked") !== null && box ? "true" : "false",
    );
    box?.remove();
  }
  for (const pre of root.querySelectorAll("pre.raw")) {
    const div = pre.ownerDocument.createElement("div");
    div.setAttribute("data-type", "raw-block");
    div.setAttribute("data-source", pre.textContent ?? "");
    pre.replaceWith(div);
  }
  for (const span of root.querySelectorAll("span.raw")) {
    span.setAttribute("data-type", "raw-inline");
    span.setAttribute("data-source", span.textContent ?? "");
  }
  for (const row of root.querySelectorAll(".wp-block-columns")) {
    row.setAttribute("data-type", "column-list");
  }
  for (const column of root.querySelectorAll(".wp-block-column")) {
    column.setAttribute("data-type", "column");
    const basis = /flex-basis:\s*([\d.]+)%/.exec(column.getAttribute("style") ?? "")?.[1];
    if (basis && !column.getAttribute("data-width")) column.setAttribute("data-width", basis);
  }
  // A caption is the image's title, which is how an image with a title renders back.
  for (const figure of root.querySelectorAll("figure")) {
    const caption = figure.querySelector("figcaption");
    const image = figure.querySelector("img");
    if (!caption) continue;
    if (image && !image.getAttribute("title") && caption.textContent?.trim()) {
      image.setAttribute("title", caption.textContent.trim());
    }
    caption.remove();
  }
}

// --- Updating in place -------------------------------------------------------------------------

// What a top-level block of a document is compared on: its rendering read back, so a block the
// document did not change compares equal to the post's own however each was written. A
// ```wordpress fence compares on the markup it holds.
export type DocBlock = { key: string; html: string };

export function opaqueKey(text: string): string {
  return `opaque:${text.trim()}`;
}

export function blockKey(block: WpBlock): string {
  const markdown = blockToMarkdown(block);
  const opaque = opaqueFence(markdown);
  return opaque !== null ? opaqueKey(opaque) : markdown.trim();
}

// The text of a ```wordpress fence, or null for anything else.
export function opaqueFence(markdown: string): string | null {
  const { doc } = parse(markdown);
  if (doc.childCount !== 1) return null;
  const node = doc.firstChild!;
  if (node.type.name !== "codeBlock" || node.attrs.language !== OPAQUE_LANGUAGE) return null;
  return node.textContent;
}

// The document's top-level blocks as Markdown source slices.
export function markdownBlocks(markdown: string): string[] {
  const { body } = parse(markdown);
  return (body.children ?? [])
    .map((span) => markdown.slice(span.from, span.to))
    .filter((text) => text.trim() !== "");
}

// The post's content with the document's blocks: the post's own markup for every block whose
// key matches one of its blocks (each used once, in any order, so a block moved keeps its
// markup), the document's rendering for the rest. Blocks that read as nothing (an empty
// paragraph) stay with the block after them. When the document has exactly the post's blocks in
// the post's order, the content is returned as it is.
export function rebaseBlocks(base: string, doc: DocBlock[]): string {
  const blocks = splitBlocks(base).map((block) => ({ block, key: blockKey(block) }));
  const used = new Set<number>();
  const out: string[] = [];
  let inOrder = true;
  let last = -1;
  for (const item of doc) {
    const index = blocks.findIndex((b, i) => !used.has(i) && b.key !== "" && b.key === item.key);
    if (index === -1) {
      inOrder = false;
      out.push(item.html);
      continue;
    }
    if (index < last) inOrder = false;
    // Empty blocks just before it come along.
    let from = index;
    while (from > 0 && blocks[from - 1]!.key === "" && !used.has(from - 1)) from--;
    for (let i = from; i <= index; i++) {
      used.add(i);
      out.push(blocks[i]!.block.raw.trim());
    }
    last = index;
  }
  const leftover = blocks.some((b, i) => !used.has(i) && b.key !== "");
  if (inOrder && !leftover) return base;
  return out.join("\n\n");
}
