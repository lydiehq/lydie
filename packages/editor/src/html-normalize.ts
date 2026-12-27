// Rewrites HTML from the web (Defuddle's standardized output, or a page's own markup) into the HTML
// Lydie's parse rules read: math, footnotes, callouts, toggles, tables Markdown can hold, embeds,
// lazy images. What Markdown has no syntax for becomes the nearest readable form.
import { mathmlToLatex } from "./mathml";

export type ImageRef = { src: string; alt: string; title: string | null };

// Images travel through the parse as this text, so they stay inline (Markdown's images are, the
// editor's are blocks) and keep their link: `[![alt](src)](href)`.
export const IMAGE_MARK = /\ue000(\d+)\ue001/g;
const imageMark = (index: number) => `\ue000${index}\ue001`;

const BLOCK_TAGS = new Set(
  "address article aside blockquote details dialog dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main nav ol p pre section table ul".split(
    " ",
  ),
);

function isBlock(node: Node): boolean {
  return node.nodeType === 1 && BLOCK_TAGS.has((node as Element).localName);
}

function el(
  doc: Document,
  tag: string,
  attrs: Record<string, string> = {},
  children: (Node | string)[] = [],
) {
  const element = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  element.append(...children);
  return element;
}

function unwrap(element: Element) {
  element.replaceWith(...Array.from(element.childNodes));
}

function text(node: Node | null | undefined): string {
  return (node?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function fragmentOf(href: string | null): string | null {
  if (!href) return null;
  const hash = href.indexOf("#");
  if (hash < 0) return null;
  try {
    return decodeURIComponent(href.slice(hash + 1));
  } catch {
    return href.slice(hash + 1);
  }
}

// Elements in document order, innermost last, after earlier rewrites may have detached some.
function all(root: ParentNode, selector: string): Element[] {
  return Array.from(root.querySelectorAll(selector));
}

function connected(root: ParentNode, element: Element): boolean {
  return (root as Node).contains(element);
}

function cleanLatex(latex: string): string {
  let out = latex.trim();
  const wrapped = /^\{\\(?:displaystyle|textstyle)\s*([\s\S]*)\}$/.exec(out);
  if (wrapped?.[1] !== undefined) out = wrapped[1].trim();
  return out.replace(/^\\(?:displaystyle|textstyle)\b\s*/, "").trim();
}

// Table cells and headings hold one line in Markdown: display math there is written inline.
function mathOutput(doc: Document, latex: string, display: boolean, at: Element): Element {
  const block = display && !at.closest("td, th, h1, h2, h3, h4, h5, h6");
  const source = block ? latex.trim() : latex.replace(/\s+/g, " ").trim();
  const element = el(doc, block ? "div" : "span", {
    "data-type": block ? "math-block" : "math-inline",
  });
  element.textContent = source;
  return element;
}

// Between dollars only a backslash escapes: a bare `$`, a last `\\`, or a line of `$$` in display
// math would end the formula early and leave the rest of it as Markdown.
function containLatex(latex: string, block: boolean): string {
  if (block) {
    return latex.replace(/^[ \t]*\${2,}[ \t]*$/gm, (line) => line.replaceAll("$", "\\$"));
  }
  return latex
    .replace(/\\[\s\S]|\$/g, (match) => (match === "$" ? "\\$" : match))
    .replace(/(?<!\\)((?:\\\\)*)\\$/, "$1");
}

function latexOfMathml(math: Element): string {
  const annotation = math.querySelector(
    'annotation[encoding="application/x-tex"], annotation[encoding="TeX"], annotation[encoding="application/x-latex"]',
  );
  if (annotation?.textContent?.trim()) return cleanLatex(annotation.textContent);
  const alt = math.getAttribute("alttext");
  if (alt?.trim()) return cleanLatex(alt);
  const given = math.getAttribute("data-latex");
  const plain = (math.textContent ?? "").replace(/\s/g, "");
  // Defuddle fills data-latex with the formula's text when the page had no source: "a2+b2=c2".
  if (given?.trim() && (given.replace(/\s/g, "") !== plain || math.children.length === 0)) {
    return cleanLatex(given);
  }
  return mathmlToLatex(math) || (math.textContent ?? "").trim();
}

function math(root: ParentNode, doc: Document) {
  for (const wiki of all(root, ".mwe-math-element")) {
    if (!connected(root, wiki)) continue;
    const mathml = wiki.querySelector("math");
    const image = wiki.querySelector("img");
    const latex = mathml ? latexOfMathml(mathml) : cleanLatex(image?.getAttribute("alt") ?? "");
    const block =
      !!wiki.querySelector(".mwe-math-fallback-image-display, .mwe-math-mathml-display") ||
      mathml?.getAttribute("display") === "block";
    wiki.replaceWith(mathOutput(doc, latex, block, wiki));
  }
  for (const katex of all(root, ".katex-display, .katex")) {
    if (!connected(root, katex)) continue;
    const annotation = katex.querySelector('annotation[encoding="application/x-tex"]');
    const mathml = katex.querySelector("math");
    const latex = annotation?.textContent
      ? cleanLatex(annotation.textContent)
      : mathml
        ? latexOfMathml(mathml)
        : "";
    if (!latex) continue;
    const block = katex.classList.contains("katex-display") || !!katex.closest(".katex-display");
    katex.replaceWith(mathOutput(doc, latex, block, katex));
  }
  for (const container of all(root, "mjx-container")) {
    if (!connected(root, container)) continue;
    const mathml = container.querySelector("math");
    const latex = mathml ? latexOfMathml(mathml) : container.getAttribute("data-latex");
    if (!latex) continue;
    const block =
      container.getAttribute("display") === "true" || mathml?.getAttribute("display") === "block";
    container.replaceWith(mathOutput(doc, latex, block, container));
  }
  for (const script of all(root, 'script[type^="math/tex"], script[type^="math/asciimath"]')) {
    // MathJax 2 renders next to its source script; the rendering and preview go.
    for (let previous = script.previousElementSibling; previous;) {
      const next = previous.previousElementSibling;
      if (!/MathJax/.test(previous.className)) break;
      previous.remove();
      previous = next;
    }
    const block = (script.getAttribute("type") ?? "").includes("mode=display");
    script.replaceWith(mathOutput(doc, cleanLatex(script.textContent ?? ""), block, script));
  }
  for (const mathml of all(root, "math")) {
    if (!connected(root, mathml)) continue;
    const latex = latexOfMathml(mathml);
    const block = mathml.getAttribute("display") === "block";
    if (!latex) mathml.remove();
    else mathml.replaceWith(mathOutput(doc, latex, block, mathml));
  }
  for (const image of all(root, "img.latex[alt], img.tex[alt], img[class*='math'][alt*='\\\\']")) {
    const latex = cleanLatex(image.getAttribute("alt") ?? "");
    if (latex)
      image.replaceWith(mathOutput(doc, latex, image.classList.contains("display"), image));
  }
  for (const formula of all(root, "[data-type=math-inline], [data-type=math-block]")) {
    const latex = formula.textContent ?? "";
    const contained = containLatex(latex, formula.getAttribute("data-type") === "math-block");
    if (contained !== latex) formula.textContent = contained;
  }
}

const LANGUAGE_PATTERNS = [
  /^language-(.+)$/,
  /^lang-(.+)$/,
  /^highlight-(?:source|text)-(.+)$/,
  /^brush:(.+)$/,
];

function languageOf(element: Element | null): string | null {
  for (let node = element; node; node = node.parentElement) {
    const data = node.getAttribute("data-lang") ?? node.getAttribute("data-language");
    if (data?.trim()) return data.trim().toLowerCase();
    for (const name of Array.from(node.classList)) {
      for (const pattern of LANGUAGE_PATTERNS) {
        const match = pattern.exec(name);
        if (match?.[1]) return match[1].toLowerCase();
      }
    }
    // Pandoc: <pre class="sourceCode python">.
    if (node.classList.contains("sourceCode")) {
      const other = Array.from(node.classList).find((c) => c !== "sourceCode");
      if (other) return other.toLowerCase();
    }
    if (node.localName === "pre" || node.parentElement?.localName === "pre") continue;
    if (node !== element) break;
  }
  return null;
}

function codeBlocks(root: ParentNode, doc: Document) {
  for (const pre of all(root, "pre")) {
    if (
      pre.closest("[data-type]") &&
      !pre.closest("[data-type=callout], [data-type=footnote-definition]")
    ) {
      continue;
    }
    const code = pre.querySelector(":scope > code");
    const language =
      languageOf(code) ?? languageOf(pre) ?? languageOf(pre.parentElement?.closest("div") ?? null);
    for (const br of all(pre, "br")) br.replaceWith(doc.createTextNode("\n"));
    const inner = code ?? el(doc, "code", {}, Array.from(pre.childNodes));
    if (!code) pre.append(inner);
    inner.className = language && /^[\w#+.-]+$/.test(language) ? `language-${language}` : "";
    if (pre.children.length > 1 || pre.firstElementChild !== inner) {
      pre.replaceChildren(inner);
    }
  }
}

const FOOTNOTE_CONTAINERS =
  "#footnotes, .footnotes, .footnote-list, section[data-footnotes], [role='doc-endnotes'], ol.references";
const BACKREF_TEXT = /^(?:[\s↩↑⤴⬆^]|\ufe0e|\ufe0f)+$/u;

function footnoteLabel(id: string, index: number, used: Set<string>): string {
  const stripped = id
    .replace(/^user-content-/, "")
    .replace(/^(?:fn|footnote|endnote|note|cite_note|ftn)[:\-_]?/i, "");
  let label = /^[\w.-]+$/.test(stripped) && stripped ? stripped : String(index);
  if (used.has(label)) label = String(index);
  while (used.has(label)) label = `${label}-${index}`;
  used.add(label);
  return label;
}

function footnotes(root: ParentNode, doc: Document) {
  const items = new Map<string, Element>();
  for (const container of all(root, FOOTNOTE_CONTAINERS)) {
    for (const item of all(container, "li[id]")) {
      const outer = item.parentElement?.closest("li");
      if (!outer || !container.contains(outer)) items.set(item.id, item);
    }
  }
  for (const item of all(root, "li.footnote[id]")) items.set(item.id, item);
  if (!items.size) return;

  const labels = new Map<string, string>();
  const used = new Set<string>();
  let index = 0;
  for (const id of items.keys()) labels.set(id, footnoteLabel(id, ++index, used));

  const refIds = new Set<string>();
  for (const anchor of all(root, "a[href*='#']")) {
    const target = fragmentOf(anchor.getAttribute("href"));
    const label = target ? labels.get(target) : undefined;
    if (!label || !connected(root, anchor)) continue;
    const definition = items.get(target ?? "");
    if (definition?.contains(anchor)) continue;
    const content = text(anchor).replace(/^\[|\]$/g, "");
    if (content.length > 12) continue;
    let ref: Element = anchor;
    const sup = anchor.closest("sup");
    if (sup && text(sup).replace(/^\[|\]$/g, "") === content) ref = sup;
    for (const node of [ref, anchor, ...all(ref, "[id]")]) if (node.id) refIds.add(node.id);
    ref.replaceWith(el(doc, "sup", { "data-type": "footnote-reference", "data-label": label }));
  }

  const definitions: Element[] = [];
  for (const [id, item] of items) {
    for (const anchor of all(item, "a")) {
      const target = fragmentOf(anchor.getAttribute("href"));
      const backref =
        (target !== null && refIds.has(target)) ||
        /backref|footnote-back|reversefootnote/.test(anchor.className) ||
        anchor.hasAttribute("data-footnote-backref") ||
        anchor.getAttribute("role") === "doc-backlink" ||
        (target !== null && BACKREF_TEXT.test(anchor.textContent ?? ""));
      if (backref) {
        const sup = anchor.parentElement?.localName === "sup" ? anchor.parentElement : null;
        anchor.remove();
        if (sup && !text(sup)) sup.remove();
      }
    }
    const body = el(doc, "div", {}, Array.from(item.childNodes));
    trimTrailing(body);
    definitions.push(
      el(doc, "div", { "data-type": "footnote-definition", "data-label": labels.get(id) ?? id }, [
        body,
      ]),
    );
  }

  const containers = all(root, FOOTNOTE_CONTAINERS).filter(
    (c) => !c.parentElement?.closest(FOOTNOTE_CONTAINERS),
  );
  const anchor = containers[0];
  for (const definition of definitions) {
    if (anchor && connected(root, anchor)) anchor.before(definition);
    else root.append(definition);
  }
  for (const container of containers) {
    const previous = container.previousElementSibling;
    if (previous?.localName === "hr" && /footnote/.test(previous.className)) previous.remove();
    container.remove();
  }
  for (const item of items.values()) item.remove();
  for (const label of all(root, "h2.sr-only#footnote-label")) label.remove();
}

// Whitespace and line breaks left at the end where a backref was.
function trimTrailing(element: Element) {
  for (let node = element.lastChild; node; node = element.lastChild) {
    if (node.nodeType === 3 && !(node.textContent ?? "").trim()) node.remove();
    else if (node.nodeType === 1 && (node as Element).localName === "br") node.remove();
    else if (node.nodeType === 1 && isBlock(node)) {
      trimTrailing(node as Element);
      if (!(node.textContent ?? "").trim() && !(node as Element).querySelector("img, [data-type]"))
        node.remove();
      else break;
    } else break;
  }
  const last = element.lastChild;
  if (last?.nodeType === 3) last.textContent = (last.textContent ?? "").replace(/\s+$/, "");
}

function calloutElement(
  doc: Document,
  kind: string,
  title: string | null,
  fold: string | null,
  content: Node[],
) {
  const body = el(
    doc,
    "div",
    { "data-callout-content": "" },
    content.length ? content : [el(doc, "p")],
  );
  const attrs: Record<string, string> = { "data-type": "callout", "data-kind": kind };
  if (title) attrs["data-title"] = title;
  if (fold) attrs["data-fold"] = fold;
  return el(doc, "div", attrs, [body]);
}

const CALLOUT_ALIASES: Record<string, string> = {
  primary: "note",
  secondary: "note",
  light: "note",
  dark: "note",
  notice: "note",
  alert: "warning",
};

function calloutKind(kind: string): string {
  const clean =
    kind
      .trim()
      .toLowerCase()
      .replace(/[^\w-]/g, "") || "note";
  return CALLOUT_ALIASES[clean] ?? clean;
}

function calloutTitle(kind: string, title: string): string | null {
  return title && title.toLowerCase() !== kind.toLowerCase() ? title : null;
}

function callouts(root: ParentNode, doc: Document) {
  for (const callout of all(root, "[data-callout]").reverse()) {
    const kind = calloutKind(callout.getAttribute("data-callout") ?? "note");
    const titleElement = callout.querySelector(":scope > .callout-title");
    const title = calloutTitle(kind, text(titleElement));
    const fold = callout.getAttribute("data-callout-fold");
    titleElement?.remove();
    const content = callout.querySelector(":scope > .callout-content") ?? callout;
    callout.replaceWith(
      calloutElement(
        doc,
        kind,
        title,
        fold === "+" || fold === "-" ? fold : null,
        Array.from(content.childNodes),
      ),
    );
  }
  for (const alert of all(root, ".markdown-alert").reverse()) {
    const type = Array.from(alert.classList).find((c) => c.startsWith("markdown-alert-"));
    const kind = calloutKind(type?.slice("markdown-alert-".length) ?? "note");
    const titleElement = alert.querySelector(":scope > .markdown-alert-title");
    const title = calloutTitle(kind, text(titleElement));
    titleElement?.remove();
    alert.replaceWith(calloutElement(doc, kind, title, null, Array.from(alert.childNodes)));
  }
}

// A toggle is a foldable callout titled with its summary, as the Notion importer makes them.
function toggles(root: ParentNode, doc: Document) {
  for (const details of all(root, "details").reverse()) {
    const summary = details.querySelector(":scope > summary");
    const title = text(summary) || "Details";
    summary?.remove();
    const fold = details.hasAttribute("open") ? "+" : "-";
    details.replaceWith(calloutElement(doc, "note", title, fold, Array.from(details.childNodes)));
  }
}

function hasBlockChild(element: Element): boolean {
  return Array.from(element.childNodes).some(isBlock);
}

// Each term an item: "**Term**: definition", the definition's further blocks under it.
function definitionItem(doc: Document, terms: Element[], definition: Element): Element {
  const label = el(doc, "p");
  terms.forEach((term, index) => {
    if (index) label.append(", ");
    label.append(el(doc, "strong", {}, Array.from(term.childNodes)));
  });
  const item = el(doc, "li", {}, [label]);
  const separator = () => (!terms.length ? "" : punctuated(label) ? " " : ": ");
  if (!hasBlockChild(definition)) {
    if (text(definition)) label.append(separator(), ...Array.from(definition.childNodes));
    return item;
  }
  const first = Array.from(definition.childNodes).find((n) => isBlock(n) || text(n));
  if (first?.nodeType === 1 && (first as Element).localName === "p") {
    label.append(separator(), ...Array.from(first.childNodes));
    first.remove();
  }
  item.append(...Array.from(definition.childNodes));
  if (!terms.length) label.remove();
  return item;
}

function definitionLists(root: ParentNode, doc: Document) {
  for (const list of all(root, "dl").reverse()) {
    for (const wrapper of all(list, ":scope > div")) unwrap(wrapper);
    const items: Element[] = [];
    let terms: Element[] = [];
    let current: Element | null = null;
    for (const child of Array.from(list.children)) {
      if (child.localName === "dt") {
        if (current) [current, terms] = [null, []];
        terms.push(child);
      } else if (child.localName === "dd") {
        if (!current) items.push((current = definitionItem(doc, terms, child)));
        else if (hasBlockChild(child)) current.append(...Array.from(child.childNodes));
        else if (text(child)) current.append(el(doc, "p", {}, Array.from(child.childNodes)));
      }
    }
    if (!current) {
      for (const term of terms) {
        items.push(
          el(doc, "li", {}, [
            el(doc, "p", {}, [el(doc, "strong", {}, Array.from(term.childNodes))]),
          ]),
        );
      }
    }
    list.replaceWith(el(doc, "ul", {}, items));
  }
}

function punctuated(label: Element): boolean {
  return /[:：.?!]$/.test(text(label));
}

function figures(root: ParentNode, doc: Document) {
  for (const caption of all(root, "figcaption")) {
    if (!text(caption) && !caption.querySelector("img, [data-type]")) {
      caption.remove();
      continue;
    }
    if (hasBlockChild(caption)) {
      for (const paragraph of all(caption, "p")) {
        paragraph.replaceChildren(el(doc, "em", {}, Array.from(paragraph.childNodes)));
      }
      caption.replaceWith(el(doc, "div", {}, Array.from(caption.childNodes)));
    } else {
      caption.replaceWith(el(doc, "p", {}, [el(doc, "em", {}, Array.from(caption.childNodes))]));
    }
  }
}

function rowsOf(table: Element): Element[] {
  return all(table, "tr").filter((tr) => tr.closest("table") === table);
}

function cellsOf(row: Element): Element[] {
  return Array.from(row.children).filter((c) => c.localName === "td" || c.localName === "th");
}

const MEDIA = "img, figure, picture, video, iframe, svg";

function isLayoutTable(table: Element, rows: Element[]): boolean {
  if (table.getAttribute("role") === "presentation" || table.getAttribute("role") === "none")
    return true;
  if (table.querySelector("table")) return true;
  if (!rows.length) return true;
  const cells = rows.flatMap(cellsOf);
  if (cells.length <= 1) return true;
  // A gallery: one row of pictures, or every cell a picture with its caption.
  const media = cells.filter((cell) => cell.querySelector(MEDIA));
  if (rows.length === 1 && media.length) return true;
  return (
    media.length === cells.length && cells.some((cell) => cell.querySelector("figure, figcaption"))
  );
}

function isEmptyCell(cell: Element): boolean {
  return !text(cell) && !cell.querySelector("img, [data-type]");
}

// A cell holds one line, where paragraphs are joined with a space and a list's items with nothing.
function cellParagraphs(cell: Element, doc: Document) {
  for (const list of all(cell, "ul, ol").reverse()) {
    list.replaceWith(
      ...Array.from(list.children).map((item) =>
        el(doc, hasBlockChild(item) ? "div" : "p", {}, Array.from(item.childNodes)),
      ),
    );
  }
}

function tables(root: ParentNode, doc: Document) {
  for (const table of all(root, "table").reverse()) {
    const rows = rowsOf(table);
    const caption = table.querySelector(":scope > caption");
    const before: Node[] = [];
    if (caption && text(caption)) {
      before.push(el(doc, "p", {}, [el(doc, "em", {}, Array.from(caption.childNodes))]));
    }
    if (isLayoutTable(table, rows)) {
      const blocks = rows
        .flatMap(cellsOf)
        .map((cell) => el(doc, "div", {}, Array.from(cell.childNodes)));
      table.replaceWith(...before, ...blocks);
      continue;
    }

    // The grid with spans expanded: a spanned slot is an empty cell, so every row has every column.
    const grid: (Element | null)[][] = [];
    rows.forEach((row, r) => {
      grid[r] ??= [];
      let c = 0;
      for (const cell of cellsOf(row)) {
        while (grid[r]?.[c] !== undefined) c++;
        const colspan = Math.max(
          1,
          Math.min(50, parseInt(cell.getAttribute("colspan") ?? "1", 10) || 1),
        );
        const rowspan = Math.max(
          1,
          Math.min(rows.length - r, parseInt(cell.getAttribute("rowspan") ?? "1", 10) || 1),
        );
        for (let dr = 0; dr < rowspan; dr++) {
          const target = (grid[r + dr] ??= []);
          for (let dc = 0; dc < colspan; dc++) target[c + dc] = dr === 0 && dc === 0 ? cell : null;
        }
        c += colspan;
      }
    });
    const kept = grid
      .map((cells, r) => ({ cells, r }))
      .filter(({ cells }) => cells.some((cell) => cell && !isEmptyCell(cell)));
    const width = Math.max(0, ...kept.map(({ cells }) => cells.length));
    if (!kept.length || width === 0) {
      table.replaceWith(...before);
      continue;
    }
    const body = el(doc, "tbody");
    kept.forEach(({ cells, r }, index) => {
      const header = index === 0;
      const allHeaders = cellsOf(rows[r] as Element).every((cell) => cell.localName === "th");
      const tr = el(doc, "tr");
      for (let c = 0; c < width; c++) {
        const cell = cells[c];
        const out = el(doc, header ? "th" : "td");
        const align =
          cell?.getAttribute("align") ?? (cell as HTMLElement | null | undefined)?.style?.textAlign;
        if (align && ["left", "center", "right"].includes(align))
          out.setAttribute("style", `text-align: ${align}`);
        if (cell) {
          cellParagraphs(cell, doc);
          const content = Array.from(cell.childNodes);
          out.append(
            ...(!header && allHeaders && text(cell) ? [el(doc, "strong", {}, content)] : content),
          );
        }
        tr.append(out);
      }
      body.append(tr);
    });
    table.replaceWith(...before, el(doc, "table", {}, [body]));
  }
}

type Embed = { url: string; provider: string; thumbnail?: string };

function parseUrl(src: string): URL | null {
  try {
    return new URL(src, "https://invalid.invalid/");
  } catch {
    return null;
  }
}

function youtubeId(url: URL): string | null {
  const host = url.hostname.replace(/^(www\.|m\.)/, "");
  if (host === "youtu.be") return url.pathname.slice(1).split("/")[0] || null;
  if (host !== "youtube.com" && host !== "youtube-nocookie.com") return null;
  const match = /^\/(?:embed|v|shorts|live)\/([\w-]{6,})/.exec(url.pathname);
  if (match?.[1] && match[1] !== "videoseries") return match[1];
  return url.pathname === "/watch" ? url.searchParams.get("v") : null;
}

function embedOf(src: string): Embed | null {
  const url = parseUrl(src);
  if (!url || !/^https?:$/.test(url.protocol) || url.hostname === "invalid.invalid") return null;
  const host = url.hostname.replace(/^www\./, "");
  const id = youtubeId(url);
  if (id) {
    const start = url.searchParams.get("start") ?? url.searchParams.get("t");
    const seconds = start ? parseInt(start, 10) : 0;
    return {
      url: `https://www.youtube.com/watch?v=${id}${seconds > 0 ? `&t=${seconds}s` : ""}`,
      provider: "YouTube",
      thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    };
  }
  if (/(^|\.)youtube(-nocookie)?\.com$/.test(host) && url.searchParams.get("list")) {
    return {
      url: `https://www.youtube.com/playlist?list=${url.searchParams.get("list")}`,
      provider: "YouTube",
    };
  }
  let match: RegExpExecArray | null;
  if (host === "player.vimeo.com" && (match = /^\/video\/(\d+)/.exec(url.pathname))) {
    const hash = url.searchParams.get("h");
    return { url: `https://vimeo.com/${match[1]}${hash ? `/${hash}` : ""}`, provider: "Vimeo" };
  }
  if (/(^|\.)loom\.com$/.test(host) && (match = /^\/embed\/([\w-]+)/.exec(url.pathname))) {
    return { url: `https://www.loom.com/share/${match[1]}`, provider: "Loom" };
  }
  if (
    host === "open.spotify.com" &&
    (match = /^\/embed(?:-podcast)?\/(\w+)\/(\w+)/.exec(url.pathname))
  ) {
    return { url: `https://open.spotify.com/${match[1]}/${match[2]}`, provider: "Spotify" };
  }
  if (
    host === "codepen.io" &&
    (match = /^\/([\w-]+)\/embed\/(?:preview\/)?([\w-]+)/.exec(url.pathname))
  ) {
    return { url: `https://codepen.io/${match[1]}/pen/${match[2]}`, provider: "CodePen" };
  }
  if (host === "codesandbox.io" && (match = /^\/embed\/([\w-]+)/.exec(url.pathname))) {
    return { url: `https://codesandbox.io/s/${match[1]}`, provider: "CodeSandbox" };
  }
  if (host === "dailymotion.com" && (match = /^\/embed\/video\/(\w+)/.exec(url.pathname))) {
    return { url: `https://www.dailymotion.com/video/${match[1]}`, provider: "Dailymotion" };
  }
  if (host === "streamable.com" && (match = /^\/[eo]\/(\w+)/.exec(url.pathname))) {
    return { url: `https://streamable.com/${match[1]}`, provider: "Streamable" };
  }
  if (host === "embed.ted.com")
    return { url: `https://www.ted.com${url.pathname}`, provider: "TED" };
  if (host === "platform.twitter.com" && url.searchParams.get("id")) {
    return { url: `https://x.com/i/status/${url.searchParams.get("id")}`, provider: "X" };
  }
  if (/(^|\.)instagram\.com$/.test(host) && (match = /^\/(p|reel)\/([\w-]+)/.exec(url.pathname))) {
    return { url: `https://www.instagram.com/${match[1]}/${match[2]}/`, provider: "Instagram" };
  }
  if (/(^|\.)figma\.com$/.test(host) && url.searchParams.get("url")) {
    return { url: url.searchParams.get("url") ?? src, provider: "Figma" };
  }
  if (host === "w.soundcloud.com") return { url: url.href, provider: "SoundCloud" };
  if (/(^|\.)google\.[a-z.]+$/.test(host) && url.pathname.startsWith("/maps")) {
    return { url: url.href, provider: "Google Maps" };
  }
  return { url: url.href, provider: host };
}

const GENERIC_TITLE =
  /^(?:(?:youtube|vimeo|loom|spotify)?\s*(?:video|embed(?:ded)?)?\s*(?:player|content|frame)?|iframe)$/i;

function embedTitle(element: Element): string | null {
  const title = (element.getAttribute("title") ?? element.getAttribute("aria-label") ?? "").trim();
  return title && !GENERIC_TITLE.test(title) && !/video player$/i.test(title) ? title : null;
}

function fileName(src: string): string {
  const url = parseUrl(src);
  const last = url?.pathname.split("/").filter(Boolean).pop();
  try {
    return last ? decodeURIComponent(last) : "";
  } catch {
    return last ?? "";
  }
}

function linkedThumbnail(doc: Document, href: string, src: string, alt: string): Element {
  return el(doc, "p", {}, [el(doc, "a", { href }, [el(doc, "img", { src, alt })])]);
}

function link(doc: Document, href: string, label: string): Element {
  return el(doc, "p", {}, [el(doc, "a", { href }, [label])]);
}

function embeds(root: ParentNode, doc: Document) {
  for (const frame of all(root, "iframe")) {
    const src =
      frame.getAttribute("src") ||
      frame.getAttribute("data-src") ||
      frame.getAttribute("data-lazy-src");
    const embed = src ? embedOf(src) : null;
    if (!embed) {
      frame.remove();
      continue;
    }
    const title = embedTitle(frame);
    const replacement = embed.thumbnail
      ? linkedThumbnail(doc, embed.url, embed.thumbnail, title ?? `${embed.provider} video`)
      : link(doc, embed.url, title ? `${embed.provider}: ${title}` : embed.provider);
    frame.replaceWith(replacement);
  }
  for (const media of all(root, "video, audio")) {
    const source =
      media.getAttribute("src") ||
      media.getAttribute("data-src") ||
      media.querySelector("source[src]")?.getAttribute("src") ||
      "";
    const src = /^(blob|data):/.test(source) ? "" : source;
    const poster = media.getAttribute("poster");
    const kind = media.localName === "video" ? "Video" : "Audio";
    const embed = src ? embedOf(src) : null;
    const label = embedTitle(media) ?? (fileName(src) ? `${kind}: ${fileName(src)}` : kind);
    if (poster && !poster.startsWith("data:")) {
      const image = el(doc, "img", { src: poster, alt: label });
      media.replaceWith(
        src ? linkedThumbnail(doc, embed?.url ?? src, poster, label) : el(doc, "p", {}, [image]),
      );
    } else if (src) {
      media.replaceWith(link(doc, embed?.url ?? src, label));
    } else {
      media.remove();
    }
  }
  for (const object of all(root, "embed[src], object[data]")) {
    const src = object.getAttribute("src") ?? object.getAttribute("data") ?? "";
    const embed = embedOf(src);
    if (!embed) {
      object.remove();
      continue;
    }
    object.replaceWith(link(doc, embed.url, fileName(src) || embed.provider));
  }
}

const LAZY_ATTRIBUTES = [
  "data-src",
  "data-lazy-src",
  "data-original",
  "data-actualsrc",
  "data-hi-res-src",
  "data-full-src",
  "data-url",
];
const SRCSET_ATTRIBUTES = ["srcset", "data-srcset", "data-lazy-srcset"];
const PLACEHOLDER =
  /(?:^|[/_-])(?:blank|spacer|pixel|transparent|placeholder|lazy|loading|grey|gray)[\w-]*\.(?:gif|png|svg)(?:$|\?)/i;

function largest(srcset: string): string | null {
  let best: { url: string; size: number } | null = null;
  for (const candidate of srcset.split(/,\s+(?=\S)/)) {
    const [url, descriptor] = candidate.trim().split(/\s+/);
    if (!url) continue;
    const size = parseFloat(descriptor ?? "1") * (descriptor?.endsWith("w") ? 1 : 1000);
    if (!best || size > best.size) best = { url, size };
  }
  return best?.url ?? null;
}

function imageSource(image: Element): string | null {
  const src = image.getAttribute("src")?.trim() ?? "";
  const usable = src && !src.startsWith("data:") && !PLACEHOLDER.test(src);
  if (usable) return src;
  for (const name of LAZY_ATTRIBUTES) {
    const value = image.getAttribute(name)?.trim();
    if (value && !value.startsWith("data:") && !value.startsWith("{")) return value;
  }
  const sets = [
    ...SRCSET_ATTRIBUTES.map((name) => image.getAttribute(name)),
    ...(image.parentElement?.localName === "picture"
      ? all(image.parentElement, "source").map(
          (s) => s.getAttribute("srcset") ?? s.getAttribute("data-srcset"),
        )
      : []),
  ];
  for (const set of sets) {
    const url = set ? largest(set) : null;
    if (url && !url.startsWith("data:")) return url;
  }
  return null;
}

// A picture inlined as data, not a lazy image's few-byte placeholder. Its base64 has no place in
// Markdown; its alt text does.
function isInlined(image: Element): boolean {
  const src = image.getAttribute("src")?.trim() ?? "";
  return src.startsWith("data:") && src.length > 1024;
}

// A link to the image it wraps (a full-size view) adds nothing in Markdown.
function sameResource(href: string, src: string | null): boolean {
  if (!href || !src) return false;
  const a = parseUrl(href);
  const b = parseUrl(src);
  return href === src || (!!a && !!b && a.host === b.host && a.pathname === b.pathname);
}

const EMOJI =
  /^\p{Extended_Pictographic}(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f)*$/u;

function images(root: ParentNode, doc: Document, refs: ImageRef[]) {
  for (const noscript of all(root, "noscript")) {
    const holder = doc.createElement("template");
    holder.innerHTML = noscript.textContent ?? "";
    const inner = holder.content.querySelector("img");
    const previous = noscript.previousElementSibling;
    const placeholder =
      previous?.localName === "img" ? previous : noscript.parentElement?.querySelector("img");
    if (inner && placeholder && !imageSource(placeholder)) placeholder.replaceWith(inner);
    noscript.remove();
  }
  for (const image of all(root, "img")) {
    // A lazy image and its <noscript> twin, both kept by the extraction.
    let previous = image.previousSibling;
    while (previous?.nodeType === 3 && !(previous.textContent ?? "").trim())
      previous = previous.previousSibling;
    if (previous?.nodeType === 1 && (previous as Element).localName === "img") {
      const src = imageSource(image);
      if (src && imageSource(previous as Element) === src) {
        image.remove();
        continue;
      }
    }
  }
  for (const anchor of all(root, "a")) {
    const href = anchor.getAttribute("href") ?? "";
    const only = anchor.children.length === 1 && !text(anchor) ? anchor.firstElementChild : null;
    const self = only?.localName === "img" && sameResource(href, imageSource(only));
    if (self || anchor.getAttribute("role") === "button" || href.endsWith("#")) unwrap(anchor);
  }
  for (const image of all(root, "img")) {
    const alt = (image.getAttribute("alt") ?? "").replace(/\s+/g, " ").trim();
    if (
      EMOJI.test(alt) &&
      (image.classList.contains("emoji") || /emoji/.test(image.getAttribute("src") ?? ""))
    ) {
      image.replaceWith(alt);
      continue;
    }
    const src = imageSource(image);
    const tiny = image.getAttribute("width") === "1" && image.getAttribute("height") === "1";
    if (!src || tiny) {
      if (alt && !tiny && isInlined(image)) image.replaceWith(alt);
      else image.remove();
      continue;
    }
    refs.push({ src, alt, title: image.getAttribute("title") || null });
    image.replaceWith(doc.createTextNode(imageMark(refs.length - 1)));
  }
  for (const picture of all(root, "picture")) unwrap(picture);
  for (const svg of all(root, "svg")) svg.remove();
}

const SUPERSCRIPT: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "−": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  i: "ⁱ",
};

const SUBSCRIPT: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "−": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
  a: "ₐ",
  e: "ₑ",
  h: "ₕ",
  i: "ᵢ",
  j: "ⱼ",
  k: "ₖ",
  l: "ₗ",
  m: "ₘ",
  n: "ₙ",
  o: "ₒ",
  p: "ₚ",
  r: "ᵣ",
  s: "ₛ",
  t: "ₜ",
  u: "ᵤ",
  v: "ᵥ",
  x: "ₓ",
};

const ORDINAL = /^(?:st|nd|rd|th|er|re|e|ème|eme|o|a|º|ª|nd|ter)$/i;

function textNodes(element: Node): Text[] {
  const nodes: Text[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) nodes.push(node as Text);
    else node.childNodes.forEach(walk);
  };
  walk(element);
  return nodes;
}

// Markdown has no superscript or subscript: Unicode's when every character has one (x², H₂O),
// otherwise the text with a caret or underscore (x^(n+k)).
function scripts(root: ParentNode, doc: Document) {
  for (const element of all(root, "sup, sub").reverse()) {
    if (element.hasAttribute("data-type") || !connected(root, element)) continue;
    const content = (element.textContent ?? "").trim();
    const map = element.localName === "sup" ? SUPERSCRIPT : SUBSCRIPT;
    if (!content) {
      unwrap(element);
      continue;
    }
    if (Array.from(content).every((char) => map[char])) {
      for (const node of textNodes(element)) {
        node.data = Array.from(node.data)
          .map((char) => map[char] ?? (char.trim() ? char : ""))
          .join("");
      }
      unwrap(element);
      continue;
    }
    const before = element.previousSibling?.textContent ?? "";
    if (element.localName === "sup") {
      if (content === "TM" || content === "SM") {
        element.replaceWith(content === "TM" ? "™" : "℠");
        continue;
      }
      if (
        (ORDINAL.test(content) && /\d$/.test(before)) ||
        /^\[.*\]$/.test(content) ||
        /^[®©™*†‡§]+$/.test(content)
      ) {
        unwrap(element);
        continue;
      }
    }
    const marker = element.localName === "sup" ? "^" : "_";
    const single = Array.from(content).length === 1;
    element.before(doc.createTextNode(single ? marker : `${marker}(`));
    if (!single) element.after(doc.createTextNode(")"));
    unwrap(element);
  }
}

// Two or more line breaks in a row end a paragraph; one stays a line break.
function lineBreaks(root: ParentNode, doc: Document) {
  for (const container of all(root, "p, div, li, td, th, blockquote, dd")) {
    const children = Array.from(container.childNodes);
    const isBreak = (node: Node | undefined) =>
      node?.nodeType === 1 && (node as Element).localName === "br";
    const isBlank = (node: Node | undefined) =>
      node?.nodeType === 3 && !(node.textContent ?? "").trim();
    let hasRun = false;
    for (let i = 0; i < children.length && !hasRun; i++) {
      if (!isBreak(children[i])) continue;
      let j = i + 1;
      while (isBlank(children[j])) j++;
      if (isBreak(children[j])) hasRun = true;
    }
    if (!hasRun || container.closest("pre")) continue;

    const segments: Node[][] = [[]];
    for (let i = 0; i < children.length; i++) {
      const node = children[i] as Node;
      if (isBreak(node)) {
        let j = i + 1;
        while (isBlank(children[j])) j++;
        if (isBreak(children[j])) {
          while (isBreak(children[j]) || isBlank(children[j])) j++;
          segments.push([]);
          i = j - 1;
          continue;
        }
      }
      segments.at(-1)?.push(node);
    }
    const blocks = segments
      .filter((segment) => segment.some((n) => (n.textContent ?? "").trim() || n.nodeType === 1))
      .map((segment) =>
        segment.some(isBlock) ? el(doc, "div", {}, segment) : el(doc, "p", {}, segment),
      );
    if (container.localName === "p") container.replaceWith(...blocks);
    else container.replaceChildren(...blocks);
  }
}

function headings(root: ParentNode) {
  for (const heading of all(root, "h1, h2, h3, h4, h5, h6")) {
    for (const anchor of all(heading, "a")) {
      const target = fragmentOf(anchor.getAttribute("href"));
      const label = text(anchor);
      if (target !== null && (!label || /^[#¶§🔗]$/u.test(label))) anchor.remove();
      else if (target !== null && (label === text(heading) || target === heading.id))
        unwrap(anchor);
    }
  }
}

function checkboxOf(item: Element): Element | null {
  const box = item.querySelector(
    ":scope > input[type=checkbox], :scope > p:first-child > input[type=checkbox]",
  );
  return box && !(box.previousSibling?.textContent ?? "").trim() ? box : null;
}

// A list whose every item starts with a checkbox (GitHub's, most Markdown renderers') is a task list.
function taskLists(root: ParentNode) {
  for (const list of all(root, "ul, ol")) {
    const items = Array.from(list.children).filter((child) => child.localName === "li");
    const boxes = items.map(checkboxOf);
    if (!items.length || boxes.some((box) => !box)) continue;
    list.setAttribute("data-type", "taskList");
    items.forEach((item, index) => {
      const box = boxes[index] as Element;
      item.setAttribute("data-type", "taskItem");
      item.setAttribute("data-checked", String(box.hasAttribute("checked")));
      box.remove();
    });
  }
}

function lists(root: ParentNode, doc: Document) {
  for (const list of all(root, "ul > ul, ul > ol, ol > ul, ol > ol")) {
    const previous = list.previousElementSibling;
    if (previous?.localName === "li") previous.append(list);
    else list.replaceWith(el(doc, "li", {}, [list.cloneNode(true)]));
  }
}

function inlineTags(root: ParentNode, doc: Document) {
  for (const kbd of all(root, "kbd")) {
    if (!kbd.closest("pre, code") && !kbd.querySelector("kbd"))
      kbd.replaceWith(el(doc, "code", {}, Array.from(kbd.childNodes)));
  }
  for (const kbd of all(root, "kbd")) unwrap(kbd);
  for (const cite of all(root, "var, dfn"))
    cite.replaceWith(el(doc, "em", {}, Array.from(cite.childNodes)));
  for (const quote of all(root, "q")) quote.replaceWith("“", ...Array.from(quote.childNodes), "”");
  for (const control of all(root, "button, input, select, textarea")) control.remove();
}

// Junk characters outside code: soft hyphens and zero-width spaces split words for search, and
// non-breaking spaces read as stray indentation in Markdown.
function characters(root: ParentNode) {
  for (const node of textNodes(root as Node)) {
    if (node.parentElement?.closest("pre, code, [data-type=math-inline], [data-type=math-block]"))
      continue;
    const clean = node.data
      .replace(/[\u00ad\u200b\ufeff\ue000\ue001]/g, "")
      .replace(/\u00a0/g, " ");
    if (clean !== node.data) node.data = clean;
  }
}

export function normalizeHtml(root: ParentNode): ImageRef[] {
  const doc = (root as Node).ownerDocument ?? document;
  for (const junk of all(root, "head, style, link, meta, template, script:not([type^='math/'])"))
    junk.remove();
  characters(root);
  math(root, doc);
  codeBlocks(root, doc);
  footnotes(root, doc);
  callouts(root, doc);
  toggles(root, doc);
  definitionLists(root, doc);
  embeds(root, doc);
  figures(root, doc);
  tables(root, doc);
  scripts(root, doc);
  headings(root);
  lists(root, doc);
  taskLists(root);
  inlineTags(root, doc);
  lineBreaks(root, doc);
  const refs: ImageRef[] = [];
  images(root, doc, refs);
  return refs;
}
