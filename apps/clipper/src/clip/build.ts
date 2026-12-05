// What a page becomes when clipped as each type: a title, a Markdown body and properties, which
// the popup previews and `inbox.capture` saves. Pure: the HTML-to-Markdown step is passed in.
import type { CaptureType, Properties } from "@lydie/contract";

import type { ClipAttachment } from "../images.ts";
import type { PageData } from "../page/extract.ts";
import { postMarkdown, postProperties, postTitle } from "./post.ts";
import { findRecipe, type RecipeContext, recipeMarkdown } from "./recipe.ts";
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
    ...(findRecipe(page.jsonLd, recipeContext(page)) ? (["recipe"] as const) : []),
    ...(long ? (["article"] as const) : []),
    "bookmark" as const,
    ...(hasArticle && !long ? (["article"] as const) : []),
  ];
}

function recipeContext(page: PageData): RecipeContext {
  return { url: page.url, title: page.title, image: page.image, card: page.recipeCard };
}

export function siteOf(page: PageData): string {
  if (page.site) return page.site;
  try {
    return new URL(page.url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// "2026-11-03T10:00:00Z" → "2026-11-03"; anything not a date is left out.
export function dateOf(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  if (match) return match[1] ?? null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString().slice(0, 10);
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
  const parts: string[] = [];
  if (page.image) parts.push(`![](${page.image})`);
  if (page.description) parts.push(page.description);
  const url = page.video?.url ?? page.url;
  parts.push(`[${url}](${url})`);
  return `${parts.join("\n\n")}\n`;
}

export function buildClip(page: PageData, type: CaptureType, toMarkdown: ToMarkdown): Clip {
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
      const recipe = findRecipe(page.jsonLd, recipeContext(page));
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
