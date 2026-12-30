// HTML as apps put it on the pasteboard: trees of the tags, styles and classes the reader looks at, the
// odd shapes of particular apps, and both damaged.
import type { Random } from "./random";

const text = [
  "a",
  "word",
  "two words",
  " ",
  "  ",
  "\n",
  " \t\n ",
  "trailing ",
  " leading",
  "&nbsp;",
  "&amp;",
  "&lt;b&gt;",
  "&eacute;&Eacute;",
  "&#150;",
  "&#x1F600;",
  "&#xD83D;",
  "&#0;",
  "&#1114112;",
  "&NBSP;",
  "&nope;",
  "&amp",
  "&",
  "<",
  ">",
  "İİİ",
  "ſK",
  "😀",
  "[ ] ",
  "[x]  done",
  "[X] ",
  "[]\u00a0",
  "[ ]",
  "[link] not",
  "\u00a0",
  "\ufeff",
  "\r\n",
  "a\r\nb\rc",
  "https://a.b/c",
];

const inlineTags = [
  "b",
  "strong",
  "i",
  "em",
  "s",
  "del",
  "strike",
  "code",
  "kbd",
  "mark",
  "u",
  "ins",
  "a",
  "span",
  "span",
  "span",
  "font",
  "o:p",
  "google-sheets-html-origin",
];
const blockTags = [
  "p",
  "p",
  "p",
  "div",
  "div",
  "h1",
  "h2",
  "h6",
  "ul",
  "ol",
  "li",
  "li",
  "blockquote",
  "pre",
  "table",
  "tbody",
  "thead",
  "tr",
  "td",
  "th",
  "section",
  "dl",
  "dt",
  "dd",
  "figure",
  "figcaption",
  "details",
  "summary",
  "body",
  "center",
  "aside",
];
const voidTags = ["br", "br", "hr", "img", "img", "input", "meta", "col", "wbr"];
const droppedTags = ["style", "script", "title", "head", "template", "noscript", "svg"];

const styles = [
  "font-weight:700",
  "font-weight:400",
  "font-weight: bold",
  "font-weight:normal",
  "font-weight:599.5",
  "FONT-STYLE: Italic",
  "font-style:normal",
  "text-decoration:line-through",
  "text-decoration: underline",
  "text-decoration-line:underline line-through",
  "text-decoration:none",
  "white-space:pre",
  "white-space:pre-wrap",
  "white-space:normal",
  "white-space:",
  "text-align:center",
  "text-align: right",
  "text-align:justify",
  "mso-list:l0 level1 lfo1",
  "mso-list:l0 level2 lfo1",
  "mso-list:l0 level10 lfo1; x",
  "mso-list:Ignore",
  "mso-list: level; level3",
  ":x",
  "color:red",
];
const classNames = [
  "MsoTitle",
  "MsoNormal",
  "checkbox",
  "checkbox checkbox-on",
  "Apple-converted-space",
  "emoji",
  "contains-task-list",
  "to-do-list",
  "language-ts",
  "lang-c++",
  "highlight-source-shell x",
  "language-",
  "a\n checkbox",
];
const values: { [name: string]: readonly string[] } = {
  href: ["https://a.b/?a=1&amp;b=2", "", "javascript:alert(1)", " JavaScript:x", "data:x", "page"],
  src: ["a.png", "https://a.b/c.png", "data:image/png;base64,AAAA", "file:///x", " cid:1", ""],
  alt: ["alt", "", ":wave:", "a > b"],
  title: ["Title", ""],
  start: ["3", "1", "0", "", " 4 ", "x", "2.5", "0x10", "-2"],
  type: ["checkbox", "CHECKBOX", "text"],
  checked: [""],
  colspan: ["2", "1", "0", "x", "1.5", "3"],
  rowspan: ["2", "1", ""],
  colwidth: ["80", "80,120", "80,", "x"],
  align: ["left", "center", "right", "justify", ""],
  role: ["checkbox", "list", "presentation"],
  lang: ["en", "ts"],
  "aria-checked": ["true", "false", "mixed"],
  "aria-roledescription": ["checkbox"],
  "data-checked": ["true", "false"],
  "data-aria-level": ["1", "2", "3", "0", "x"],
  "data-language": ["js", ""],
  "data-stringify-emoji": [":a:"],
  "data-type": [
    "taskItem",
    "taskList",
    "callout",
    "column-list",
    "column",
    "wiki-link",
    "embed",
    "footnote-reference",
    "footnote-definition",
    "directive",
    "math-inline",
    "math-block",
    "raw-block",
    "raw-inline",
    "nothing",
    "",
  ],
  "data-kind": ["tip", "", "Other"],
  "data-title": ["T", ""],
  "data-fold": ["open", "closed", "+", "-", "x", ""],
  "data-target": ["Page", ""],
  "data-heading": ["H"],
  "data-block-id": ["b1"],
  "data-alias": ["A"],
  "data-label": ["1", ""],
  "data-name": ["box"],
  "data-attrs": ['{"a":1}', "[1]", "{", "3", "null", "&quot;x&quot;"],
  "data-width": ["0.5", "0", "x", "200"],
  "data-source": ["<i>x</i>", ""],
  "data-callout-content": [""],
  "data-callout-title": [""],
  "data-directive-content": [""],
};
const usual: { [tag: string]: readonly string[] } = {
  a: ["href", "href", "data-type", "data-target"],
  img: ["src", "src", "alt", "title", "aria-roledescription", "data-stringify-emoji"],
  input: ["type", "type", "checked"],
  ol: ["start", "start"],
  li: ["role", "aria-checked", "data-type", "data-checked", "data-aria-level"],
  td: ["colspan", "rowspan", "colwidth", "align"],
  th: ["colspan", "rowspan", "colwidth", "align"],
  pre: ["data-language", "lang"],
  div: ["data-type", "data-kind", "data-fold", "data-callout-content", "data-directive-content"],
  span: ["data-type", "data-source"],
};

function attribute(random: Random, name: string, value: string): string {
  const own = random.chance(0.1) ? name.toUpperCase() : name;
  const quoted = value.replaceAll('"', "&quot;");
  if (!value && random.chance(0.5)) return own;
  return random.weighted([
    [8, `${own}="${quoted}"`],
    [2, `${own}='${value.replaceAll("'", "&#39;")}'`],
    [1, `${own} = "${quoted}"`],
    [/^[^\s"'=<>`]+$/.test(value) ? 2 : 0, `${own}=${value}`],
  ]);
}

function attributes(random: Random, tag: string): string {
  const all: string[] = [];
  const known = usual[tag] ?? [];
  while (random.chance(known.length ? 0.55 : 0.2)) {
    const name = known.length && random.chance(0.8) ? random.pick(known) : null;
    const own = name ?? random.pick(Object.keys(values));
    all.push(attribute(random, own, random.pick(values[own]!)));
  }
  if (random.chance(0.3)) {
    const style = Array.from({ length: 1 + random.int(3) }, () => random.pick(styles));
    all.push(attribute(random, "style", style.join(random.pick([";", "; ", ";;"]))));
  }
  if (random.chance(0.12)) all.push(attribute(random, "class", random.pick(classNames)));
  return all.map((each) => random.pick([" ", " ", "\n"]) + each).join("");
}

const words = (random: Random) =>
  Array.from({ length: 1 + random.int(3) }, () => random.pick(text)).join("");

function node(random: Random, depth: number): string {
  const kind = random.next();
  if (depth <= 0 || kind < 0.3) return words(random);
  if (kind < 0.4) {
    const tag = random.pick(voidTags);
    return `<${tag}${attributes(random, tag)}${random.pick([">", "/>", " />"])}`;
  }
  if (kind < 0.44) {
    const tag = random.pick(droppedTags);
    const close = random.pick([tag, tag.toUpperCase(), tag]);
    return `<${tag}${attributes(random, tag)}>${random.pick(["", "p { }", "<p>in", "</p>"])}</${close}>`;
  }
  if (kind < 0.47) return random.pick(["<!-- c -->", "<!--[if x]><b><![endif]-->", "<!doctype x>"]);
  const tag = random.pick(random.chance(0.45) ? inlineTags : blockTags);
  const inside = nodes(random, depth - 1, tag);
  const own = random.chance(0.05) ? tag.toUpperCase() : tag;
  const end = random.chance(0.1) ? "" : `</${own}>`;
  return `<${own}${attributes(random, tag)}>${inside}${end}`;
}

const within: { [tag: string]: readonly string[] } = {
  ul: ["li", "li", "li", "ul"],
  ol: ["li", "li", "ol"],
  table: ["tr", "tbody", "thead"],
  tbody: ["tr"],
  thead: ["tr"],
  tr: ["td", "td", "th"],
};

function nodes(random: Random, depth: number, parent = ""): string {
  const count = random.int(4);
  const known = within[parent];
  return Array.from({ length: count }, () => {
    if (!known || random.chance(0.15)) return node(random, depth);
    const tag = random.pick(known);
    return `<${tag}${attributes(random, tag)}>${nodes(random, depth, tag)}</${tag}>`;
  }).join("");
}

const wordItem = (random: Random, content: string) =>
  `<p class=MsoListParagraph style='mso-list:l0 level${1 + random.int(3)} lfo1'><![if !supportLists]>` +
  `<span style='mso-list:Ignore'>${random.pick(["·", "o", "1.", "3.", "(a)", "iv)", "10.", "abcdef."])}` +
  `<span>&nbsp; </span></span><![endif]>${content}<o:p></o:p></p>`;
const webItem = (random: Random, content: string) =>
  `<div class="ListContainerWrapper"><${random.pick(["ul", "ol"])} start="${1 + random.int(3)}">` +
  `<li data-aria-level="${1 + random.int(3)}"><p>${content}</p></li></ul></ol></div>`;
const googleItem = (random: Random, content: string) =>
  `<li role="checkbox" aria-checked="${random.chance(0.5)}"><img src="data:x" aria-roledescription="checkbox">` +
  `<p style="white-space:pre-wrap">${content}</p></li>`;
const notionItem = (random: Random, content: string) =>
  `<ul class="to-do-list"><li><div class="checkbox checkbox-${random.pick(["on", "off"])}"></div> ` +
  `<span>${content}</span></li></ul>`;
const githubItem = (random: Random, content: string) =>
  `<li class="task-list-item"><input type="checkbox"${random.pick(["", " checked"])}> ${content}</li>`;

function shapes(random: Random): string {
  const item = random.pick([wordItem, wordItem, webItem, googleItem, notionItem, githubItem]);
  const items = Array.from({ length: 1 + random.int(4) }, () =>
    item(random, random.chance(0.7) ? words(random) : node(random, 2)),
  );
  const joined = items.join(random.pick(["", "\n", "<br>"]));
  return random.pick([
    joined,
    `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">${joined}</b>`,
    `<ul class="contains-task-list">${joined}</ul>`,
    `<html><head><style>p{}</STYLE></head><body><!--StartFragment-->${joined}<!--EndFragment--></body></html>`,
  ]);
}

function damaged(random: Random, html: string): string {
  let out = html;
  for (let i = 1 + random.int(3); i > 0; i--) {
    const at = random.int(out.length + 1);
    const to = Math.min(out.length, at + random.int(12));
    out = random.pick([
      () => out.slice(0, at) + out.slice(to),
      () => out.slice(0, to) + out.slice(at),
      () =>
        out.slice(0, at) +
        random.pick(["<", ">", '"', "'", "&", "</", "<!", "/", "="]) +
        out.slice(at),
      () => out.slice(0, to),
    ])();
  }
  return out;
}

export function randomHTML(random: Random): string {
  const made = Array.from({ length: 1 + random.int(3) }, () =>
    random.chance(0.25) ? shapes(random) : node(random, 1 + random.int(4)),
  ).join(random.pick(["", "\n"]));
  return random.chance(0.15) ? damaged(random, made) : made;
}
