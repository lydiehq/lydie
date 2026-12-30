// Reading RSS 2.0 and Atom feeds, without a DOM (the same in the browser, Electron and tests).
// Feeds are small and regular; this reads elements by their qualified name ("letterboxd:filmTitle"),
// CDATA and the XML entities, which is all a connector needs.
import { decodeEntities, XML_ENTITIES } from "../entities.ts";
import type { AppCore } from "../plugin-core.ts";
import type { SourceContext, SourceDef } from "./types.ts";

export type FeedEntry = {
  // Element text by qualified name, first occurrence ("title", "letterboxd:filmYear").
  get(name: string): string | null;
  // An attribute of the first element with that name (Atom's <link href>, <enclosure url>).
  attr(name: string, attribute: string): string | null;
  // The entry's raw XML, for what a connector needs beyond the above.
  xml: string;
};

// At most this many entries are read from a feed; the rest are ignored.
export const MAX_FEED_ENTRIES = 500;

// Everything here scans with indexOf and fixed-length regex matches: a feed is up to a few
// megabytes of untrusted text, and a lazy `[\s\S]*?` over many unterminated tags is quadratic.

export function decodeXml(text: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const open = text.indexOf("<![CDATA[", i);
    if (open < 0) break;
    const close = text.indexOf("]]>", open + 9);
    if (close < 0) break;
    out += decodeEntities(text.slice(i, open), XML_ENTITIES) + text.slice(open + 9, close);
    i = close + 3;
  }
  return out + decodeEntities(text.slice(i), XML_ENTITIES);
}

type Tag = { start: number; end: number; attrs: string; selfClosing: boolean };

// The start tags `<name ...>` in `xml`, in order. `name` is matched as written, or without
// regard to case with `ignoreCase` (HTML).
function* startTags(xml: string, name: string, ignoreCase = false): Generator<Tag> {
  const re = new RegExp(`<${escapeName(name)}(?=[\\s/>])`, ignoreCase ? "gi" : "g");
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const from = m.index + m[0].length;
    const end = xml.indexOf(">", from);
    if (end < 0) return; // No later tag can end either.
    const selfClosing = xml[end - 1] === "/";
    yield {
      start: m.index,
      end: end + 1,
      attrs: xml.slice(from, selfClosing ? end - 1 : end),
      selfClosing,
    };
    re.lastIndex = end + 1;
  }
}

// The attributes of a start tag, read left to right in one pass; the first of a name wins.
function attributes(attrs: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/y;
  let i = 0;
  while (i < attrs.length) {
    while (i < attrs.length && /[\s/]/.test(attrs[i]!)) i++;
    if (i >= attrs.length) break;
    re.lastIndex = i;
    const m = re.exec(attrs);
    if (!m) {
      // A stray quote or "=": an unterminated value takes the rest of the tag.
      const q = attrs[i]!;
      if (q === '"' || q === "'") {
        const close = attrs.indexOf(q, i + 1);
        if (close < 0) break;
        i = close + 1;
      } else i++;
      continue;
    }
    const key = m[1]!.toLowerCase();
    if (!out.has(key)) out.set(key, m[2] ?? m[3] ?? m[4] ?? "");
    i = re.lastIndex;
  }
  return out;
}

const escapeName = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The text of the first `<name>…</name>` in `xml`, undecoded.
function elementText(xml: string, name: string): string | null {
  const closing = `</${name}>`;
  for (const tag of startTags(xml, name)) {
    if (tag.selfClosing) continue;
    const close = xml.indexOf(closing, tag.end);
    // Without a closing tag after this one, there is none after a later one either.
    return close < 0 ? null : xml.slice(tag.end, close);
  }
  return null;
}

function entry(xml: string): FeedEntry {
  return {
    xml,
    get(name) {
      const raw = elementText(xml, name);
      if (raw === null) return null;
      const text = decodeXml(raw).trim();
      return text === "" ? null : text;
    },
    attr(name, attribute) {
      for (const tag of startTags(xml, name)) {
        const value = attributes(tag.attrs).get(attribute.toLowerCase());
        return value === undefined ? null : decodeXml(value);
      }
      return null;
    },
  };
}

// The items of an RSS feed (<item>) or the entries of an Atom feed (<entry>), in feed order, at
// most MAX_FEED_ENTRIES.
export function parseFeed(xml: string): FeedEntry[] {
  if (!/<(rss|feed|rdf:RDF)[\s>]/.test(xml)) throw new Error("This is not an RSS or Atom feed");
  const out: FeedEntry[] = [];
  const re = /<(item|entry)(?=[\s>])/g;
  // Element names with no closing tag after some point, so none after a later one either.
  const unclosed = new Set<string>();
  for (let m = re.exec(xml); m && out.length < MAX_FEED_ENTRIES; m = re.exec(xml)) {
    const name = m[1]!;
    const open = xml.indexOf(">", m.index);
    if (open < 0) break;
    re.lastIndex = open + 1;
    if (xml[open - 1] === "/" || unclosed.has(name)) continue;
    const close = xml.indexOf(`</${name}>`, open + 1);
    if (close < 0) {
      unclosed.add(name);
      continue;
    }
    out.push(entry(xml.slice(open + 1, close)));
    re.lastIndex = close + name.length + 3;
  }
  return out;
}

// `raw` as an absolute http(s) address (https only with `httpsOnly`), or null. Whitespace, control
// characters, `"`, backslashes, backticks and `<>` are refused, and `()` too with `inMarkdown` (an address
// that goes into `![](…)` or `[](…)`), so the address cannot end a Markdown link or an HTML
// attribute early.
export function safeUrl(
  raw: string | null | undefined,
  options: { httpsOnly?: boolean; inMarkdown?: boolean } = {},
): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (text.length > 4096 || /[\s\u0000-\u001f\u007f"`\\<>]/.test(text)) return null;
  if (options.inMarkdown && /[()]/.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && (options.httpsOnly || url.protocol !== "http:")) return null;
  return text;
}

// A feed entry's address: RSS <link>, else Atom <link href> (rel alternate or none), else <guid>.
export function entryLink(e: FeedEntry): string | null {
  const rss = safeUrl(e.get("link"));
  if (rss) return rss;
  for (const tag of startTags(e.xml, "link")) {
    const attrs = attributes(tag.attrs);
    const href = attrs.get("href");
    if (href && (attrs.get("rel") ?? "alternate") === "alternate") {
      const url = safeUrl(decodeXml(href));
      if (url) return url;
    }
  }
  return safeUrl(e.get("guid") ?? e.get("id"));
}

// The first <img src> in a piece of HTML (feed descriptions carry posters and covers this way):
// an https address that is safe to put in `![](…)`.
export function firstImage(html: string | null): string | null {
  if (!html) return null;
  for (const tag of startTags(html, "img", true)) {
    const src = attributes(tag.attrs).get("src");
    if (src) return safeUrl(decodeXml(src), { httpsOnly: true, inMarkdown: true });
  }
  return null;
}

// Removes `<script>…</script>` and `<style>…</style>` with their contents.
function dropScripts(html: string): string {
  const open = /<(script|style)(?=[\s/>])/gi;
  let out = "";
  let i = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    out += html.slice(i, m.index);
    const close = new RegExp(`</${m[1]}\\s*>`, "gi");
    close.lastIndex = m.index;
    const c = close.exec(html);
    if (!c) return out;
    i = c.index + c[0].length;
    open.lastIndex = i;
  }
  return out + html.slice(i);
}

// HTML as plain paragraphs (a review in a feed's description, as a page's text). The result is
// plain text, not Markdown: `&lt;b&gt;` comes out as `<b>`. Pass it through `markdownText` before
// it goes into a page's Markdown.
export function htmlToText(html: string | null): string {
  if (!html) return "";
  return decodeXml(
    dropScripts(html)
      .replace(/<img\b[^<>]*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p\s*>/gi, "\n\n")
      .replace(/<[^<>]+>/g, ""),
  )
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Characters escaped wherever they are: they start code, emphasis, links, embeds (`![[…]]`),
// HTML, math, tags, block ids, tables and attributes.
const INLINE = /[\\`*_[\]<>|$#^{}]/;

// Plain text as Markdown that reads as exactly that text: nothing in it becomes a link, an image,
// an embed, HTML, an entity or a block. For text from outside (a feed, an API) that goes into a
// page's Markdown; property values (a title, an author) stay plain.
export function markdownText(text: string): string {
  return text
    .split(/\r\n?|\n/)
    .map((raw) => {
      const line = raw.replace(/^[ \t]+/, "");
      let out = "";
      for (let i = 0; i < line.length; i++) {
        const ch = line[i]!;
        const prev = line[i - 1];
        const next = line[i + 1];
        let esc = INLINE.test(ch);
        if (ch === "&") {
          esc = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/.test(
            line.slice(i, i + 40),
          );
        } else if (ch === "~" || ch === "=" || ch === "%" || ch === ":") {
          // Strikethrough, highlight, comments and directives are doubled (or tripled) marks;
          // a line-start "=" or "~" could also underline a heading or open a fence.
          esc = next === ch || prev === ch || (i === 0 && ch !== ":");
        } else if (i === 0 && (ch === "-" || ch === "+")) {
          esc = true; // A list item or a thematic break.
        }
        out += esc ? "\\" + ch : ch;
      }
      // An ordered list item: "1. " or "1) ".
      return out.replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, "$1\\$2");
    })
    .join("\n");
}

// Whether `source` can run in this window: one that needs the shell's fetch only where it has one.
export function sourceAvailable(app: Pick<AppCore, "net">, source: SourceDef): boolean {
  return !source.needsNet || Boolean(app.net);
}

// The context a source's pull or search runs with in this window.
export function sourceContext(
  app: Pick<AppCore, "net">,
  source: SourceDef,
  signal?: AbortSignal,
): SourceContext {
  const getText: SourceContext["getText"] =
    source.needsNet && app.net
      ? (url) => app.net!.getText(url)
      : async (url) => {
          const res = await fetch(url, { ...(signal ? { signal } : {}), credentials: "omit" });
          return {
            status: res.status,
            contentType: res.headers.get("content-type"),
            text: await res.text(),
          };
        };
  return signal ? { getText, signal } : { getText };
}
