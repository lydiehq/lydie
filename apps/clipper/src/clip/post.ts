import { cutText } from "@lydie/contract";
import type { Properties } from "@lydie/contract";

import type { PostData } from "../page/post.ts";

const TITLE_MAX = 80;

// The caption's first line that says something (not only hashtags and mentions), cut at a word.
export function postTitle(post: PostData): string {
  const lines = post.caption.split("\n").map((line) => line.trim());
  const line = lines.find((l) => l.replace(/(?:^|\s)[#@][\p{L}\p{N}_.]+/gu, "").trim()) ?? "";
  if (line) return shorten(line, TITLE_MAX);
  return post.handle ? `@${post.handle} on ${post.site}` : "";
}

function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = cutText(text, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

export function postProperties(post: PostData): Properties {
  const properties: Properties = { Site: post.site };
  if (post.handle) properties.Author = `@${post.handle}`;
  const published = localDate(post.published);
  if (published) properties.Published = published;
  return properties;
}

// The day the site shows, which is the reader's own: a post from 22:06 UTC on the 4th is the 5th
// in Copenhagen.
function localDate(iso: string): string | null {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"]/g,
    (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c]};`,
  );
}

// Built as HTML and converted, so the caption's own `*`, `_` and `#` stay text.
export function postMarkdown(post: PostData, toMarkdown: (html: string) => string): string {
  const url = escapeHtml(post.url);
  const html = [
    ...post.images.map((i) => `<p><img src="${escapeHtml(i.src)}" alt="${escapeHtml(i.alt)}"></p>`),
    ...post.caption
      .split(/\n{2,}/)
      .filter((p) => p.trim())
      .map((p) => `<p>${p.split("\n").map(escapeHtml).join("<br>")}</p>`),
    ...(post.video ? [`<p>Video: <a href="${url}">watch on ${post.site}</a></p>`] : []),
    ...(post.incomplete
      ? [`<p>More slides: <a href="${url}">see them on ${post.site}</a></p>`]
      : []),
    `<p><a href="${url}">${url}</a></p>`,
  ];
  return toMarkdown(html.join(""));
}
