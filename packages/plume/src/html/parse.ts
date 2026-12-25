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

const NAMED: Record<string, string> = {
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
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[1]!.toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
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
      const end = html.indexOf("-->", lt + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/.exec(html.slice(lt, lt + 4096));
    if (!tag) {
      if (/^<[!?]/.test(html.slice(lt, lt + 2))) {
        const end = html.indexOf(">", lt);
        at = end < 0 ? html.length : end + 1;
      } else {
        current().children.push("<");
        at = lt + 1;
      }
      continue;
    }
    at = lt + tag[0].length;
    const name = tag[2]!.toLowerCase();
    if (tag[1]) {
      if (name === "p" && !isOpen("p")) open("p", {});
      if (name === "br") open("br", {});
      else close(name);
      continue;
    }
    if (DROPPED.has(name)) {
      const end = html.toLowerCase().indexOf(`</${name}`, at);
      if (end < 0) at = html.length;
      else {
        const closing = html.indexOf(">", end);
        at = closing < 0 ? html.length : closing + 1;
      }
      continue;
    }
    open(name, parseAttrs(tag[3]!.replace(/\/$/, "")));
  }
  return root;
}
