import { isUuid } from "@lydie/contract";
import {
  columnShares,
  type ImageAlign,
  parse,
  readImageAlias,
  splitImageAlt,
  tableColumnWidths,
} from "@lydie/markdown";
import type { Mark, Node } from "prosemirror-model";

// Markdown → HTML for read-only share pages and for connectors (render-kit.ts's `toHtml`). Built from the parsed document, never from raw
// Markdown, so only the tags below can appear: every text and attribute is escaped, raw HTML in a
// body is shown as text, and URLs are limited to http(s), mailto, relative paths and data:image.
// Safe to insert with innerHTML; class names are for the page's stylesheet.

export type RenderOptions = {
  // URL for a wiki link's target (title or path as written), or null to render it as plain text.
  resolveLink?: (target: string) => string | null;
  // The title of the page an id names, or null when the reader may not learn it.
  titleOf?: (id: string) => string | null;
  // For publishing: the URL an image or file reference should point at. undefined leaves the
  // source as written; null drops the reference (an attachment that is not available).
  resolveAsset?: (src: string) => string | null | undefined;
  // The `src` an image gets, given its checked URL (share pages send remote images through an
  // image proxy). undefined keeps the URL. Publishing leaves it out: destinations get the
  // original addresses.
  imageSrc?: (url: string) => string | undefined;
  // Between top-level blocks (publishing uses "\n" so line diffs work on the HTML).
  blockSeparator?: string;
  // Wraps each top-level block, each column and each block in a column (Gutenberg block comments).
  wrapBlock?: (node: Node, html: string) => string;
  // Math as `\(…\)` / `\[…\]` text, which MathJax and KaTeX plugins pick up.
  mathDelimiters?: boolean;
};

const COLLECTION = /\.base$/i;

// What a link or an embed is called where it cannot be shown: a collection by its title, and what is
// written by id by the title of what it names. null: only an id is known, which says nothing to a reader.
export function targetName(target: string, titleOf?: RenderOptions["titleOf"]): string | null {
  const name = target.replace(COLLECTION, "");
  const isId: boolean = isUuid(name);
  if (isId) return titleOf?.(name.toLowerCase()) ?? null;
  return name === target ? target : name.split("/").pop()!;
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

const SAFE_URL = /^(?:https?:|mailto:|[/#.]|[^:/?#]+(?:[/?#]|$))/i;
const SAFE_IMAGE_DATA = /^data:image\/(?:png|gif|jpe?g|webp|avif);base64,[a-z0-9+/=\s]+$/i;

export function safeUrl(url: string, image = false): string | null {
  const trimmed = url.trim();
  if (image && SAFE_IMAGE_DATA.test(trimmed)) return trimmed;
  // Control characters can hide a scheme from the check ("java\nscript:").
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return SAFE_URL.test(trimmed) ? trimmed : null;
}

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;

const attr = (name: string, value: string | number | null | undefined) =>
  value === null || value === undefined || value === ""
    ? ""
    : ` ${name}="${escapeHtml(String(value))}"`;

// Left is where an image sits anyway; editor-content.css draws the other two.
const alignAttr = (align: ImageAlign | null) =>
  align === "center" || align === "right" ? attr("data-align", align) : "";

export function renderMarkdown(markdown: string, options: RenderOptions = {}): string {
  return blocks(parse(markdown).doc, options);
}

// A sequence of blocks (the page, a column), each wrapped and separated as the options say.
function blocks(node: Node, options: RenderOptions): string {
  const out: string[] = [];
  node.forEach((child) => {
    const html = render(child, options);
    if (html) out.push(options.wrapBlock ? options.wrapBlock(child, html) : html);
  });
  return out.join(options.blockSeparator ?? "");
}

// A row of columns in the editor's markup (`data-type`), which editor-content.css lays out: each
// column's share of the row is its flex-grow, as in the editor. Without that stylesheet the
// columns stack.
function columns(node: Node, options: RenderOptions): string {
  const widths: (number | null)[] = [];
  node.forEach((column) => {
    const width = column.attrs.width as unknown;
    widths.push(typeof width === "number" && Number.isFinite(width) && width > 0 ? width : null);
  });
  const shares = columnShares(widths);
  const out: string[] = [];
  node.forEach((column, _offset, i) => {
    const html = `<div class="column" data-type="column"${attr("data-width", widths[i])} style="flex-grow: ${String(shares[i])}">${blocks(column, options)}</div>`;
    out.push(options.wrapBlock ? options.wrapBlock(column, html) : html);
  });
  return `<div class="columns" data-type="column-list">${out.join(options.blockSeparator ?? "")}</div>`;
}

// Column widths as the editor draws them (@lydie/editor's LydieTableView): a <colgroup>, and the
// table as wide as its columns, laid out fixed, when all have a width; else at least that wide,
// a column without a width counted at the editor's minimum.
function tableOpen(node: Node): string {
  const widths = tableColumnWidths(node);
  if (!widths.some((width) => width !== null)) return "<table>";
  const total = widths.reduce<number>((sum, width) => sum + (width ?? 48), 0);
  const style = widths.includes(null) ? `min-width: ${total}px` : `width: ${total}px`;
  const cols = widths.map((width) =>
    width === null ? "<col>" : `<col style="width: ${width}px">`,
  );
  const fixed = widths.includes(null) ? "" : " data-column-widths";
  return `<table${fixed}${attr("style", style)}><colgroup>${cols.join("")}</colgroup>`;
}

// A callout is the editor's markup (@lydie/editor's `data-type="callout"`, title and content, and
// its node view's icon), which editor-content.css styles; the classes are for other stylesheets.
// The icon's size attributes keep it small where no stylesheet applies. There is no fold toggle
// here, so a folded callout shows its content.
const CALLOUT_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" class="size-4 shrink-0"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8h.002M11 11h1v6h.5m8.5-5a9 9 0 1 1-18 0 9 9 0 0 1 18 0"/></svg>';

function assetUrl(src: string, options: RenderOptions, image: boolean): string | null {
  const resolved = options.resolveAsset?.(src);
  if (resolved === null) return null;
  const url = safeUrl(resolved ?? src, image);
  return url && image ? imageSrc(url, options) : url;
}

function imageSrc(url: string, options: RenderOptions): string {
  return options.imageSrc?.(url) ?? url;
}

function renderChildren(node: Node, options: RenderOptions): string {
  let out = "";
  node.forEach((child) => (out += render(child, options)));
  return out;
}

function renderInline(node: Node, options: RenderOptions): string {
  let out = "";
  node.forEach((child) => {
    let html = render(child, options);
    // Marks wrap from the outside in.
    for (const mark of [...child.marks].reverse()) html = wrapMark(mark, html, options);
    out += html;
  });
  return out;
}

function wrapMark(mark: Mark, html: string, options: RenderOptions): string {
  switch (mark.type.name) {
    case "bold":
      return `<strong>${html}</strong>`;
    case "italic":
      return `<em>${html}</em>`;
    case "strike":
      return `<s>${html}</s>`;
    case "highlight":
      return `<mark>${html}</mark>`;
    case "code":
      return `<code>${html}</code>`;
    case "link": {
      const raw = String(mark.attrs.href ?? "");
      const href = options.resolveAsset ? assetUrl(raw, options, false) : safeUrl(raw);
      if (!href) return html;
      return `<a${attr("href", href)}${attr("title", mark.attrs.title as string | null)} rel="noopener noreferrer nofollow">${html}</a>`;
    }
    default:
      return html;
  }
}

function render(node: Node, options: RenderOptions): string {
  const a = node.attrs as Record<string, unknown>;
  switch (node.type.name) {
    case "text":
      return escapeHtml(node.text ?? "");
    case "paragraph":
      return `<p>${renderInline(node, options)}</p>`;
    case "heading": {
      const level = Math.min(Math.max(Number(a.level) || 1, 1), 6);
      return `<h${level}>${renderInline(node, options)}</h${level}>`;
    }
    case "bulletList":
      return `<ul>${renderChildren(node, options)}</ul>`;
    case "orderedList":
      return `<ol${Number(a.start) !== 1 ? attr("start", Number(a.start) || 1) : ""}>${renderChildren(node, options)}</ol>`;
    case "listItem":
      return `<li>${renderChildren(node, options)}</li>`;
    case "taskList":
      return `<ul class="task-list">${renderChildren(node, options)}</ul>`;
    case "taskItem":
      return `<li class="task-item"><input type="checkbox" disabled${a.checked ? " checked" : ""}>${renderChildren(node, options)}</li>`;
    case "blockquote":
      return `<blockquote>${renderChildren(node, options)}</blockquote>`;
    case "codeBlock": {
      const language = typeof a.language === "string" ? a.language.split(/\s/)[0] : "";
      return `<pre><code${language ? attr("class", `language-${language}`) : ""}>${escapeHtml(node.textContent)}</code></pre>`;
    }
    case "horizontalRule":
      return "<hr>";
    case "hardBreak":
      return "<br>";
    case "image": {
      const src = assetUrl(str(a.src, ""), options, true);
      const { alt, align, width } = splitImageAlt(a.alt as string | null);
      if (!src) return escapeHtml(alt);
      return `<img${attr("src", src)}${attr("alt", alt)}${attr("title", a.title as string | null)}${attr("width", width === null ? null : String(width))}${alignAttr(align)} loading="lazy">`;
    }
    case "table":
      // In the editor's wrapper (TipTap's), which editor-content.css scrolls across the page.
      return `<div class="tableWrapper">${tableOpen(node)}${renderChildren(node, options)}</table></div>`;
    case "tableRow":
      return `<tr>${renderChildren(node, options)}</tr>`;
    case "tableHeader":
    case "tableCell": {
      const tag = node.type.name === "tableHeader" ? "th" : "td";
      const align = ["left", "center", "right"].includes(String(a.align)) ? String(a.align) : null;
      // The cell's single paragraph, without the <p>.
      const inner = node.firstChild ? renderInline(node.firstChild, options) : "";
      return `<${tag}${attr("data-align", align)}>${inner}</${tag}>`;
    }
    case "callout": {
      const kind = str(a.kind, "note");
      // A Notion toggle (@lydie/editor's turn-into.ts): its first block is the line that shows,
      // the rest opens under it. A <details>, so it opens and closes without script.
      if (kind.toLowerCase() === "toggle") {
        const line = node.firstChild;
        // A summary holds a heading or text, not a paragraph.
        const summary = !line
          ? ""
          : line.type.name === "paragraph"
            ? renderInline(line, options)
            : render(line, options);
        let rest = "";
        node.forEach((child, _offset, i) => {
          if (i > 0) rest += render(child, options);
        });
        return `<details class="toggle" data-type="toggle"${a.fold === "-" || a.fold === "closed" ? "" : " open"}><summary>${summary}</summary><div class="toggle-body">${rest}</div></details>`;
      }
      const title = str(a.title) || kind.charAt(0).toUpperCase() + kind.slice(1);
      return `<div class="callout" data-type="callout"${attr("data-kind", kind.toLowerCase())}><div class="callout-title" data-callout-title>${CALLOUT_ICON}${escapeHtml(title)}</div><div class="callout-body" data-callout-content>${renderChildren(node, options)}</div></div>`;
    }
    case "wikiLink": {
      const target = str(a.target, "");
      const heading = str(a.heading);
      const name = targetName(target, options.titleOf) ?? target;
      const label = str(a.alias) || (heading ? `${name}#${heading}`.replace(/^#/, "") : name);
      const resolved = options.resolveLink?.(target);
      const href = resolved ? safeUrl(resolved) : null;
      return href
        ? `<a class="wikilink"${attr("href", href)}>${escapeHtml(label)}</a>`
        : `<span class="wikilink">${escapeHtml(label)}</span>`;
    }
    case "embed": {
      const target = str(a.target, "");
      const asset = options.resolveAsset?.(target);
      if (asset !== undefined) {
        const src = asset === null ? null : safeUrl(asset, true);
        if (!src) return "";
        const { align, width } = readImageAlias(a.alias as string | null);
        return /\.(png|jpe?g|gif|webp|avif|svg|heic)$/i.test(target)
          ? `<p><img${attr("src", imageSrc(src, options))}${attr("alt", target.replace(/\.[^.]+$/, ""))}${attr("width", width === null ? null : String(width))}${alignAttr(align)} loading="lazy"></p>`
          : `<p><a${attr("href", src)}>${escapeHtml(target)}</a></p>`;
      }
      const resolved = options.resolveLink?.(target);
      const href = resolved ? safeUrl(resolved) : null;
      const name = targetName(target, options.titleOf);
      if (name === null) return "";
      const label = escapeHtml(name);
      return `<div class="embed">${href ? `<a${attr("href", href)}>${label}</a>` : label}</div>`;
    }
    case "mathInline":
      return options.mathDelimiters
        ? `<span class="math-inline">\\(${escapeHtml(node.textContent)}\\)</span>`
        : `<span class="math-inline">${escapeHtml(node.textContent)}</span>`;
    case "mathBlock":
      return options.mathDelimiters
        ? `<div class="math-block">\\[${escapeHtml(node.textContent)}\\]</div>`
        : `<div class="math-block">${escapeHtml(node.textContent)}</div>`;
    case "footnoteReference": {
      const label = str(a.label, "");
      return `<sup class="footnote-ref"><a${attr("href", `#fn-${label}`)}>${escapeHtml(label)}</a></sup>`;
    }
    case "footnoteDefinition": {
      const label = str(a.label, "");
      return `<div class="footnote"${attr("id", `fn-${label}`)}><span class="footnote-label">${escapeHtml(label)}</span>${renderChildren(node, options)}</div>`;
    }
    case "columnList":
      return columns(node, options);
    case "directive":
      return `<div class="directive"${attr("data-name", str(a.name, ""))}>${renderChildren(node, options)}</div>`;
    case "rawBlock": {
      const source = str(a.source, "");
      // Obsidian comments are not shown; anything else raw (HTML included) is shown as text.
      if (source.startsWith("%%")) return "";
      return `<pre class="raw">${escapeHtml(source)}</pre>`;
    }
    case "rawInline": {
      const source = str(a.source, "");
      if (source.startsWith("%%")) return "";
      return `<span class="raw">${escapeHtml(source)}</span>`;
    }
    default:
      return node.isLeaf ? "" : renderChildren(node, options);
  }
}
