// HTML as other apps put it on the pasteboard, into a tree, without a DOM. Forgiving the way
// browsers are where it matters for that: implied end tags for paragraphs, list items and table
// cells, void elements, entities; script, style and the head's contents are dropped.

export type HTMLElement = { tag: string; attrs: Record<string, string>; children: HTMLNode[] };
export type HTMLNode = HTMLElement | string;

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const DROPPED = new Set(["script", "style", "title", "head", "template", "noscript", "svg"]);

// Tags that close an open <p>, as the HTML parser does.
const CLOSES_P = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "div",
  "dl",
  "fieldset",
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
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);

// Latin-1's names, from U+00A0 on.
const LATIN =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn " +
  "sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave " +
  "Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN " +
  "szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute " +
  "icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml " +
  "yacute thorn yuml";

// What &#128; to &#159; mean to browsers: Windows-1252, as old Word documents wrote them.
const WINDOWS =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

// A map: a page may name an entity "constructor", which every object has.
const NAMED = new Map(
  Object.entries({
    euro: "\u20ac",
    larr: "\u2190",
    uarr: "\u2191",
    rarr: "\u2192",
    darr: "\u2193",
    le: "\u2264",
    ge: "\u2265",
    ne: "\u2260",
    minus: "\u2212",
    infin: "\u221e",
    sbquo: "\u201a",
    bdquo: "\u201e",
    lsaquo: "\u2039",
    rsaquo: "\u203a",
    ensp: "\u2002",
    emsp: "\u2003",
    thinsp: "\u2009",
    check: "\u2713",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    lsquo: "‘",
    rsquo: "’",
    ldquo: "“",
    rdquo: "”",
    bull: "•",
    middot: "·",
    copy: "©",
    reg: "®",
    trade: "™",
    times: "×",
    shy: "­",
    zwj: "‍",
    zwnj: "‌",
  }),
);

for (const [index, name] of LATIN.split(" ").entries())
  if (!NAMED.has(name)) NAMED.set(name, String.fromCharCode(0xa0 + index));

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z\d]*);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      if (code >= 0x80 && code < 0xa0) return WINDOWS[code - 0x80]!;
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED.get(name) ?? NAMED.get(name.toLowerCase()) ?? whole;
  });
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1]!.toLowerCase();
    if (!Object.hasOwn(attrs, name))
      attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

// Where the tag that starts at `from` ends: the first `>` outside quotes, or any when a quote is
// never closed. A picture in an attribute makes a tag of megabytes, so no pattern over all of it.
function tagEnd(html: string, from: number): number {
  let quote = "";
  for (let at = from; at < html.length; at++) {
    const char = html[at]!;
    if (quote) {
      const close = html.indexOf(quote, at);
      if (close < 0) break;
      at = close;
      quote = "";
    } else if (char === ">") return at;
    else if ((char === '"' || char === "'") && /=\s*$/.test(html.slice(Math.max(from, at - 8), at)))
      quote = char;
  }
  return html.indexOf(">", from);
}

export function parseHTMLTree(html: string): HTMLElement {
  const root: HTMLElement = { tag: "#root", attrs: {}, children: [] };
  const stack: HTMLElement[] = [root];
  const current = () => stack[stack.length - 1]!;
  const isOpen = (tag: string) => stack.some((element) => element.tag === tag);
  // Closes up to and including the nearest `tag`, not past one of `stops`.
  const close = (tag: string, stops: readonly string[] = []) => {
    for (let index = stack.length - 1; index > 0; index--) {
      const open = stack[index]!.tag;
      if (open === tag) {
        stack.length = index;
        return;
      }
      if (stops.includes(open)) return;
    }
  };

  const open = (tag: string, attrs: Record<string, string>) => {
    if (CLOSES_P.has(tag) && isOpen("p")) close("p", ["td", "th", "li", "blockquote", "div"]);
    if (tag === "li") close("li", ["ul", "ol"]);
    if (tag === "td" || tag === "th") {
      close("td", ["tr", "table"]);
      close("th", ["tr", "table"]);
    }
    if (tag === "tr") close("tr", ["table", "thead", "tbody", "tfoot"]);
    if (tag === "thead" || tag === "tbody" || tag === "tfoot") {
      for (const part of ["thead", "tbody", "tfoot"]) close(part, ["table"]);
    }
    const element: HTMLElement = { tag, attrs, children: [] };
    current().children.push(element);
    if (!VOID.has(tag)) stack.push(element);
  };

  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf("<", at);
    const textEnd = lt < 0 ? html.length : lt;
    if (textEnd > at) current().children.push(decodeEntities(html.slice(at, textEnd)));
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      // Windows puts line ends after what was copied, which are no space of it.
      if (html.startsWith("<!--EndFragment-->", lt)) break;
      const end = html.indexOf("-->", lt + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt, lt + 128));
    const tagStop = tag ? tagEnd(html, lt + tag[0].length) : -1;
    if (!tag || tagStop < 0) {
      if (/^<[!?]/.test(html.slice(lt, lt + 2))) {
        const end = html.indexOf(">", lt);
        at = end < 0 ? html.length : end + 1;
      } else {
        current().children.push("<");
        at = lt + 1;
      }
      continue;
    }
    at = tagStop + 1;
    const inside = html.slice(lt + tag[0].length, tagStop);
    const name = tag[2]!.toLowerCase();
    if (tag[1]) {
      if (name === "p" && !isOpen("p")) open("p", {});
      if (name === "br") open("br", {});
      else close(name);
      continue;
    }
    if (DROPPED.has(name)) {
      // Not in a lower-case copy: some letters are longer there, and a page can have a thousand icons.
      const ending = new RegExp(`</${name}`, "gi");
      ending.lastIndex = at;
      const end = ending.exec(html)?.index ?? -1;
      if (end < 0) at = html.length;
      else {
        const closing = html.indexOf(">", end);
        at = closing < 0 ? html.length : closing + 1;
      }
      continue;
    }
    open(name, parseAttrs(inside.replace(/\/$/, "")));
  }
  return root;
}
