// Reading RSS 2.0 and Atom feeds, without a DOM (the same in the browser, Electron and tests).
// Feeds are small and regular; this reads elements by their qualified name ("letterboxd:filmTitle"),
// CDATA and the XML entities, which is all a connector needs.
import type { AppApi } from "../plugin.ts";
import type { SourceContext, SourceDef } from "./types.ts";

export type FeedEntry = {
  // Element text by qualified name, first occurrence ("title", "letterboxd:filmYear").
  get(name: string): string | null;
  // An attribute of the first element with that name (Atom's <link href>, <enclosure url>).
  attr(name: string, attribute: string): string | null;
  // The entry's raw XML, for what a connector needs beyond the above.
  xml: string;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, cdata: string) =>
      cdata.replace(/&/g, "\uE000amp;"),
    )
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return Number.isFinite(code) && code > 0 && code < 0x110000
          ? String.fromCodePoint(code)
          : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\uE000amp;/g, "&");
}

const escapeName = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function entry(xml: string): FeedEntry {
  return {
    xml,
    get(name) {
      const n = escapeName(name);
      const m = new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`).exec(xml);
      if (!m) return null;
      const text = decodeXml(m[1]!).trim();
      return text === "" ? null : text;
    },
    attr(name, attribute) {
      const n = escapeName(name);
      const tag = new RegExp(`<${n}(\\s[^>]*?)/?>`).exec(xml);
      if (!tag) return null;
      const a = new RegExp(`\\s${escapeName(attribute)}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(
        tag[1]!,
      );
      return a ? decodeXml(a[2] ?? a[3] ?? "") : null;
    },
  };
}

// The items of an RSS feed (<item>) or the entries of an Atom feed (<entry>), in feed order.
export function parseFeed(xml: string): FeedEntry[] {
  if (!/<(rss|feed|rdf:RDF)[\s>]/.test(xml)) throw new Error("This is not an RSS or Atom feed");
  const out: FeedEntry[] = [];
  const re = /<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) out.push(entry(m[2]!));
  return out;
}

// A feed entry's address: RSS <link>, else Atom <link href> (rel alternate or none), else <guid>.
export function entryLink(e: FeedEntry): string | null {
  const rss = e.get("link");
  if (rss && /^https?:\/\//.test(rss)) return rss;
  const atom = /<link\b[^>]*?>/g;
  for (let m = atom.exec(e.xml); m; m = atom.exec(e.xml)) {
    const tag = m[0];
    const rel = /\srel\s*=\s*["']([^"']*)["']/.exec(tag)?.[1] ?? "alternate";
    const href = /\shref\s*=\s*["']([^"']*)["']/.exec(tag)?.[1];
    if (href && rel === "alternate") return decodeXml(href);
  }
  const guid = e.get("guid") ?? e.get("id");
  return guid && /^https?:\/\//.test(guid) ? guid : null;
}

// The first <img src> in a piece of HTML (feed descriptions carry posters and covers this way).
export function firstImage(html: string | null): string | null {
  if (!html) return null;
  const m = /<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/i.exec(html);
  return m && /^https:\/\//.test(m[1]!) ? decodeXml(m[1]!) : null;
}

// HTML as plain paragraphs (a review in a feed's description, as a page's text).
export function htmlToText(html: string | null): string {
  if (!html) return "";
  return decodeXml(
    html
      .replace(/<img\b[^>]*>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>\s*/gi, "\n\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Whether `source` can run in this window: one that needs the shell's fetch only where it has one.
export function sourceAvailable(app: Pick<AppApi, "net">, source: SourceDef): boolean {
  return !source.needsNet || Boolean(app.net);
}

// The context a source's pull or search runs with in this window.
export function sourceContext(
  app: Pick<AppApi, "net">,
  source: SourceDef,
  signal?: AbortSignal,
): SourceContext {
  const getText: SourceContext["getText"] =
    source.needsNet && app.net
      ? (url) => app.net!.getText(url)
      : async (url) => {
          const res = await fetch(url, { signal: signal ?? null, credentials: "omit" });
          return {
            status: res.status,
            contentType: res.headers.get("content-type"),
            text: await res.text(),
          };
        };
  return signal ? { getText, signal } : { getText };
}
