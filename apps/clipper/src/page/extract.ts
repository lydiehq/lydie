// Runs in the page being clipped (injected by the popup, see page/entry.ts): reads what a clip
// needs and returns plain data. Defuddle finds the article; it strips scripts from the document it
// is given, so it gets a copy and the page is left as it was. Defuddle may not fetch anything
// (useAsync: false): a clip reads only the page in front of you.
import Defuddle from "defuddle";

import { extractPost } from "./post.ts";
import type { PostData } from "./post.ts";

export type PageData = {
  url: string;
  title: string;
  site: string;
  author: string;
  published: string;
  description: string;
  image: string;
  // The article, as HTML with absolute links and image sources.
  contentHtml: string;
  wordCount: number;
  // The selected part of the page, as HTML ("" when nothing is selected).
  selectionHtml: string;
  // Every JSON-LD object on the page (arrays and @graph flattened).
  jsonLd: unknown[];
  post?: PostData;
};

export function extractPage(doc: Document): PageData {
  const url = doc.location?.href ?? doc.URL;
  const result = new Defuddle(doc.cloneNode(true) as Document, { url, useAsync: false }).parse();
  return {
    url,
    title: (result.title || doc.title).trim(),
    site: result.site.trim(),
    author: result.author.trim(),
    published: result.published.trim(),
    description: result.description.trim(),
    image: absolute(result.image, doc.baseURI),
    contentHtml: absolutise(result.content, doc.baseURI),
    wordCount: result.wordCount,
    selectionHtml: absolutise(selectionHtml(doc), doc.baseURI),
    jsonLd: readJsonLd(doc),
    ...withPost(doc, url),
  };
}

// A post the reader can't make sense of is clipped like any other page.
function withPost(doc: Document, url: string): { post?: PostData } {
  try {
    const post = extractPost(doc, url);
    return post ? { post } : {};
  } catch {
    return {};
  }
}

function selectionHtml(doc: Document): string {
  const selection = doc.getSelection();
  if (!selection || selection.isCollapsed || !selection.toString().trim()) return "";
  const box = doc.createElement("div");
  for (let i = 0; i < selection.rangeCount; i++) {
    box.append(selection.getRangeAt(i).cloneContents());
  }
  return box.innerHTML;
}

export function readJsonLd(doc: Document): unknown[] {
  const out: unknown[] = [];
  const add = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(add);
    else if (value && typeof value === "object") {
      out.push(value);
      const graph = (value as { "@graph"?: unknown })["@graph"];
      if (graph) add(graph);
    }
  };
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      add(JSON.parse(script.textContent ?? ""));
    } catch {
      // A page's broken JSON-LD is its own business.
    }
  }
  return out;
}

function absolute(value: string, base: string): string {
  if (!value) return "";
  try {
    return new URL(value, base).toString();
  } catch {
    return value;
  }
}

// Links and images resolved against the page, so they still work from inside Lydie.
export function absolutise(html: string, base: string): string {
  if (!html) return "";
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const a of doc.querySelectorAll("a[href]")) {
    a.setAttribute("href", absolute(a.getAttribute("href") ?? "", base));
  }
  for (const img of doc.querySelectorAll("img")) {
    const src = img.getAttribute("src") || img.getAttribute("data-src") || "";
    if (src) img.setAttribute("src", absolute(src, base));
    img.removeAttribute("srcset");
  }
  return doc.body.innerHTML;
}
