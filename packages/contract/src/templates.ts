// Workspace templates (LYD-502): a few pages, usually with a collection, that a person adds to a
// workspace in one step (`template.install`). Not a collection's row templates (`templateIds`).
//
// A template's source is a folder in the folder format, `client/templates/<slug>/content/`, so
// the same files open in Lydie's local mode and in Obsidian. `client/scripts/templates.ts` reads
// each one through the file bridge into a `TemplateBundle` (`generated/templates.ts`), which is
// what installs, and lists them in `generated/template-catalog.ts`. The bundles are loaded only
// through `@lydie/contract/templates`, so the main entry carries the catalog, not the pages.
import { z } from "zod";

import { TEMPLATE_CATALOG } from "../generated/template-catalog.ts";
import type { DefinitionInput } from "./database/entities.ts";
import type { Properties } from "./entities.ts";

export type TemplateSummary = {
  // The template's folder name and its id in links (`/template/<slug>`) and operations.
  slug: string;
  // The title of its top page.
  title: string;
  // One or two sentences for the gallery and the install dialog.
  description: string;
  // The top page's icon (frontmatter `icon`), if any.
  icon: string | null;
  // Pages it adds, collections and rows included.
  pageCount: number;
};

// A page of a template. Ids are the template's own: installing gives every page a new one.
export type TemplatePage = {
  id: string;
  // A page of the template; null for the top page.
  parentId: string | null;
  title: string;
  properties: Properties;
  // Lydie Markdown. Links to the template's pages are written as in the folder (by title or path).
  markdown: string;
};

export type TemplateDatabase = {
  // The page that is the collection.
  id: string;
  definition: DefinitionInput;
};

export type TemplateBundle = TemplateSummary & {
  rootId: string;
  // Parents before their children, siblings in order.
  pages: TemplatePage[];
  databases: TemplateDatabase[];
};

export const TEMPLATES: readonly TemplateSummary[] = TEMPLATE_CATALOG;

const slugs = TEMPLATE_CATALOG.map((t) => t.slug) as [string, ...string[]];

export const TemplateSlug = z
  .enum(slugs)
  .describe(
    `Which template: ${TEMPLATE_CATALOG.map((t) => `${t.slug} (${t.title.toLowerCase()})`).join(", ")}.`,
  );

export function templateSummary(slug: string): TemplateSummary | null {
  return TEMPLATES.find((t) => t.slug === slug) ?? null;
}
