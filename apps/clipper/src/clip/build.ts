// What a page becomes when clipped as each type: a title, a Markdown body and properties, which
// the popup previews and `inbox.capture` saves. Pure: the HTML-to-Markdown step is passed in.
import type { CaptureType, Properties } from "@lydie/contract";
import { extract, parse, schema, serialize } from "@lydie/markdown";

import type { ClipAttachment } from "../images.ts";
import type { PageData } from "../page/extract.ts";
import { localDate } from "./copy.ts";
import { postMarkdown, postProperties, postTitle } from "./post.ts";
import { findRecipe, type Recipe, recipeMarkdown } from "./recipe.ts";
import { fitMarkdown, restNote } from "./text.ts";
import { videoMarkdown, videoProperties } from "./video.ts";

export type Clip = {
  type: CaptureType;
  title: string;
  markdown: string;
  url: string;
  properties: Properties;
  // An article whose page holds only its start (a paywall's teaser): the popup says so.
  partial?: boolean;
  // Names the copied images: "<prefix>-1.jpg".
  imagePrefix?: string;
  attachments?: ClipAttachment[];
};

export type ToMarkdown = (html: string) => string;

// An article needs a body worth reading; shorter pages are saved as bookmarks.
const ARTICLE_MIN_WORDS = 120;

export const TYPE_LABELS: Record<CaptureType, string> = {
  article: "Article",
  selection: "Selection",
  bookmark: "Bookmark",
  recipe: "Recipe",
  video: "Video",
  post: "Post",
};

// The types this page can be clipped as, the likeliest first: what you selected, then a post or a
// recipe, then the article, then a bookmark (a short page is a bookmark before it is an article).
// A video page is a video first, and never an article (that would be its description).
export function typesFor(page: PageData): CaptureType[] {
  if (page.video) {
    return ["video", ...(page.selectionHtml.trim() ? (["selection"] as const) : []), "bookmark"];
  }
  const hasArticle = page.contentHtml.trim() !== "";
  const long = hasArticle && page.wordCount >= ARTICLE_MIN_WORDS;
  return [
    ...(page.selectionHtml.trim() ? (["selection"] as const) : []),
    ...(page.post ? (["post"] as const) : []),
    ...(recipeOf(page) ? (["recipe"] as const) : []),
    ...(long ? (["article"] as const) : []),
    "bookmark" as const,
    ...(hasArticle && !long ? (["article"] as const) : []),
  ];
}

function recipeOf(page: PageData): Recipe | null {
  const { url, title, image, recipeCard: card } = page;
  try {
    return findRecipe(page.jsonLd, { url, title, image, card });
  } catch {
    return null;
  }
}

export function siteOf(page: PageData): string {
  if (page.site) return page.site;
  try {
    return new URL(page.url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const TIME_ZONE = /\b(?:GMT|UTC|[ECMP][SD]T)\b|:\d{2}(?:\.\d+)?\s*(?:Z|[+-]\d{2}:?\d{2})\b/i;

// "2026-11-03T10:00:00Z" → "2026-11-03"; anything not a date is left out. A date without a time
// zone is parsed as local time, so its day is the local one.
export function dateOf(value: string): string | null {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(value.trim())?.[0];
  if (day) {
    const date = new Date(`${day}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day) ? day : null;
  }
  const date = new Date(value);
  if (!/(?<!\d)\d{4}(?!\d)/.test(value) || Number.isNaN(date.getTime())) return null;
  return TIME_ZONE.test(value) ? date.toISOString().slice(0, 10) : localDate(date);
}

function base(page: PageData): Properties {
  const properties: Properties = {};
  const site = siteOf(page);
  if (site) properties.Site = site;
  if (page.author) properties.Author = page.author;
  const published = dateOf(page.published);
  if (published) properties.Published = published;
  return properties;
}

function bookmarkMarkdown(page: PageData): string {
  const url = page.video?.url ?? page.url;
  const paragraphs = [
    ...(page.image ? [schema.node("image", { src: page.image, alt: "", title: null })] : []),
    ...page.description
      .split(/\s*\n\s*\n\s*/)
      .filter((text) => text.trim())
      .map((text) => schema.text(text)),
    ...(url ? [schema.text(url, [schema.mark("link", { href: url, title: null })])] : []),
  ].map((content) => schema.node("paragraph", null, [content]));
  return serialize(schema.node("doc", null, paragraphs));
}

// A page that can't be converted (malformed markup) is still a bookmark.
export function buildClip(page: PageData, type: CaptureType, toMarkdown: ToMarkdown): Clip {
  let clip: Clip;
  try {
    clip = convert(page, type, toMarkdown);
  } catch {
    clip = convert(page, "bookmark", toMarkdown);
  }
  const markdown = fitMarkdown(withoutTags(clip.markdown), () => restNote(clip.url));
  return { ...clip, markdown, properties: fitProperties(clip.properties) };
}

// A page's hashtags and colours are not tags of the workspace it is saved to.
const withoutTags = (markdown: string) =>
  extract(markdown).tags.length > 0
    ? serialize(parse(markdown).doc, null, { plainTags: true })
    : markdown;

// A capture refuses a longer property value, which a badly marked-up page can produce.
const PROPERTY_TEXT_MAX = 2_000;

function fitProperties(properties: Properties): Properties {
  return Object.fromEntries(
    Object.entries(properties).map(([key, value]) => [
      key,
      typeof value === "string" ? value.slice(0, PROPERTY_TEXT_MAX) : value,
    ]),
  );
}

function convert(page: PageData, type: CaptureType, toMarkdown: ToMarkdown): Clip {
  const title = page.title || siteOf(page) || page.url;
  const clip = {
    type,
    title,
    url: page.video?.url ?? page.url,
    properties: base(page),
    partial: type === "article" && page.partial,
  };
  switch (type) {
    case "selection":
      return { ...clip, markdown: toMarkdown(page.selectionHtml) || bookmarkMarkdown(page) };
    case "article":
      return { ...clip, markdown: toMarkdown(page.contentHtml) || bookmarkMarkdown(page) };
    case "recipe": {
      const recipe = recipeOf(page);
      if (!recipe) return { ...clip, markdown: bookmarkMarkdown(page) };
      const properties: Properties = { ...clip.properties };
      if (recipe.author && !properties.Author) properties.Author = recipe.author;
      if (recipe.servings) properties.Servings = recipe.servings;
      if (recipe.prepTime) properties["Prep time"] = recipe.prepTime;
      if (recipe.cookTime) properties["Cook time"] = recipe.cookTime;
      if (recipe.totalTime) properties["Total time"] = recipe.totalTime;
      if (recipe.category) properties.Category = recipe.category;
      if (recipe.cuisine) properties.Cuisine = recipe.cuisine;
      if (recipe.calories !== null) properties.Calories = recipe.calories;
      if (recipe.rating !== null) properties.Rating = recipe.rating;
      const notes = page.recipeCard?.notesHtml ? toMarkdown(page.recipeCard.notesHtml) : "";
      return {
        ...clip,
        title: recipe.name || title.replace(/\s+recipe$/i, ""),
        markdown: recipeMarkdown(recipe, notes),
        properties,
      };
    }
    case "video": {
      const video = page.video;
      if (!video) return { ...clip, markdown: bookmarkMarkdown(page) };
      const published = dateOf(video.published) ?? clip.properties.Published;
      const properties = videoProperties(video, typeof published === "string" ? published : null);
      return {
        ...clip,
        title: video.title || title,
        markdown: videoMarkdown(video) || bookmarkMarkdown(page),
        properties,
      };
    }
    case "post": {
      if (!page.post) return { ...clip, markdown: bookmarkMarkdown(page) };
      return {
        ...clip,
        title: postTitle(page.post) || title,
        url: page.post.url,
        markdown: postMarkdown(page.post, toMarkdown),
        properties: postProperties(page.post),
        imagePrefix: [page.post.handle, page.post.id].filter(Boolean).join("-"),
      };
    }
    case "bookmark":
      return { ...clip, markdown: bookmarkMarkdown(page) };
  }
}
