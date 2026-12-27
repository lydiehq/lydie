// Runs in the page being clipped (injected by the popup, see page/entry.ts): reads what a clip
// needs and returns plain data. Defuddle finds the article in a prepared copy of the page
// (snapshot.ts), so the page is left as it was. Defuddle may not fetch anything (useAsync:
// false): a clip reads only the page in front of you. The one exception is a YouTube video's
// transcript, fetched afterwards from YouTube itself (video.ts, fetchVideoExtras).
import Defuddle from "defuddle";

import { markCodeLanguages } from "./code.ts";
import { resolveImages } from "./images.ts";
import { type Cut, readCut, removePrompt } from "./partial.ts";
import { extractPost } from "./post.ts";
import type { PostData } from "./post.ts";
import { readRecipeCard, type RecipeCard } from "./recipe-card.ts";
import { selectionHtml } from "./selection.ts";
import { snapshotDocument } from "./snapshot.ts";
import { absoluteUrl, resolveFragmentLinks, resolveLinks, withoutTracking } from "./urls.ts";
import { readVideo } from "./video.ts";
import type { VideoData } from "./video.ts";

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
  // The article on the page is likely only its start (a paywall's teaser).
  partial: boolean;
  // The selected part of the page, as HTML ("" when nothing is selected).
  selectionHtml: string;
  // Every JSON-LD object on the page (arrays and @graph flattened).
  jsonLd: unknown[];
  // A recipe plugin's card: ingredient groups and notes, which JSON-LD leaves out.
  recipeCard?: RecipeCard;
  // A video page's video (YouTube, Vimeo), else null.
  video: VideoData | null;
  post?: PostData;
};

export function extractPage(doc: Document): PageData {
  const url = withoutTracking(doc.location?.href ?? doc.URL);
  const base = doc.baseURI;
  const jsonLd = readJsonLd(doc);
  const selection = attempt(() => selectionHtml(doc), "");
  const fallback = pageMetadata(doc, url, selection, jsonLd);
  const result = attempt(() => new Defuddle(prepare(doc), { url, useAsync: false }).parse(), null);
  if (!result) return fallback;
  const { contentHtml, partial } = finish(result.content, base, (html) =>
    readCut(doc, jsonLd, html, result.wordCount),
  );
  return {
    ...fallback,
    title: titleOf(result.title.trim() || fallback.title, result.site.trim() || fallback.site),
    site: result.site.trim() || fallback.site,
    // Wikipedia's author is "Wikipedia": that is the site, not who wrote it.
    author: authorOf(result.author.trim(), result.site.trim() || fallback.site),
    published: result.published.trim() || fallback.published,
    description: result.description.trim() || fallback.description,
    image: absoluteUrl(result.image, base) || fallback.image,
    contentHtml,
    wordCount: result.wordCount,
    partial,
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

// The copy Defuddle reads: shadow DOM in place, code blocks labelled with their language, one
// full-size image per <img>, links absolute and without click tracking. Each step is optional.
function prepare(doc: Document): Document {
  const copy = attempt(() => snapshotDocument(doc), null) ?? (doc.cloneNode(true) as Document);
  const body = copy.body;
  if (body) {
    attempt(() => markCodeLanguages(body), undefined);
    attempt(() => resolveImages(body, doc.baseURI), undefined);
    attempt(() => resolveLinks(body, doc.baseURI), undefined);
  }
  return copy;
}

// After Defuddle: same-page links whose target was left out point back at the page, and a
// partial article loses the paywall's prompt. Parsing a string is what a page's Trusted Types
// policy forbids, so that part may fail; the HTML then stays as Defuddle gave it.
function finish(
  html: string,
  base: string,
  cutOf: (html: string) => Cut,
): { contentHtml: string; partial: boolean } {
  const { partial, prompt } = attempt(() => cutOf(html), { partial: false, prompt: false });
  if (!html) return { contentHtml: "", partial };
  const contentHtml = attempt(() => {
    const body = new DOMParser().parseFromString(html, "text/html").body;
    resolveFragmentLinks(body, base);
    if (prompt) removePrompt(body);
    return body.innerHTML;
  }, html);
  return { contentHtml, partial };
}

// Card HTML with absolute links and full-size images, as the article gets.
function absoluteHtml(html: string, base: string): string {
  if (!html) return "";
  return attempt(() => {
    const body = new DOMParser().parseFromString(html, "text/html").body;
    resolveImages(body, base);
    resolveLinks(body, base);
    return body.innerHTML;
  }, html);
}

// "A post | Example" → "A post" when Example is the site; "… (Published 2022)", which the New
// York Times adds to older stories, goes too.
export function titleOf(title: string, site: string): string {
  let out = title.replace(/\s*\(Published \d{4}\)$/, "");
  if (site) {
    const escaped = site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const trimmed = out.replace(new RegExp(`\\s+[|\\-–—·•:]\\s+${escaped}$`, "i"), "");
    if (trimmed.trim()) out = trimmed;
  }
  return out.trim();
}

function authorOf(author: string, site: string): string {
  return author.toLowerCase() === site.toLowerCase() ? "" : author;
}

function attempt<T>(run: () => T, otherwise: T): T {
  try {
    return run();
  } catch {
    return otherwise;
  }
}

function meta(doc: Document, ...names: string[]): string {
  for (const name of names) {
    const el = doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`);
    const value = el?.getAttribute("content")?.trim();
    if (value) return value;
  }
  return "";
}

function datePublished(jsonLd: unknown[]): string {
  for (const value of jsonLd) {
    const date = (value as { datePublished?: unknown }).datePublished;
    if (typeof date === "string" && date.trim()) return date.trim();
  }
  return "";
}

// What a bookmark needs, read without Defuddle: the fallback when it fails, and the values it
// leaves empty.
function pageMetadata(doc: Document, url: string, selection: string, jsonLd: unknown[]): PageData {
  return {
    url,
    title: titleOf(
      meta(doc, "og:title", "twitter:title") || doc.title.trim(),
      meta(doc, "og:site_name", "application-name"),
    ),
    site: meta(doc, "og:site_name", "application-name"),
    author: "",
    published:
      meta(doc, "article:published_time", "og:article:published_time", "datePublished") ||
      datePublished(jsonLd),
    description: meta(doc, "og:description", "description", "twitter:description"),
    image: absoluteUrl(meta(doc, "og:image", "twitter:image"), doc.baseURI),
    contentHtml: "",
    wordCount: 0,
    partial: false,
    selectionHtml: selection,
    jsonLd,
    video: attempt(() => readVideo(doc, url, jsonLd), null),
    ...withPost(doc, url),
    recipeCard: attempt(
      () => readRecipeCard(doc, (html) => absoluteHtml(html, doc.baseURI)),
      undefined,
    ),
  };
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
