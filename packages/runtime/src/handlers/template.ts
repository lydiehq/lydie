// template.install (LYD-502): a template's pages written through ordinary operations, as steps of
// one composite, so it is one undo step, lands the same in a folder, this browser's database or
// the core, and each step is logged with the ids it made (a replay does not need the template).
import { isUuid, LydieError } from "@lydie/contract";
import type { DatabaseDefinition, Operations, TemplateBundle, TemplatePage } from "@lydie/contract";

import type { Handlers } from "../runtime.ts";
import { linkKey } from "../text.ts";
import { requireLive } from "./doc.ts";

export const templateHandlers: Handlers<Operations> = {
  async "template.install"(ctx, input) {
    // Loaded on first use: the contract's main entry point carries only the catalog.
    const { templateBundle } = await import("@lydie/contract/templates");
    const bundle = templateBundle(input.template);
    if (!bundle) throw new LydieError("not_found", `There is no template "${input.template}"`);
    const { workspaceId } = input;
    const parentId = input.parentId ?? null;
    if (parentId) {
      const parent = await requireLive(ctx.tx, parentId);
      if (parent.workspaceId !== workspaceId)
        throw new LydieError("invalid_input", "The parent is in another workspace");
    }
    const siblings = await ctx.tx.docs.children(workspaceId, parentId);
    const rootTitle = uniqueTitle(
      bundle.title,
      siblings.map((d) => d.title),
    );
    const ids = freshIds(bundle, () => ctx.ids.uuid());
    const databases = new Map(bundle.databases.map((d) => [d.id, d]));

    // Pages first, parents before children, without bodies, so the links the bodies make resolve
    // to pages that exist. A collection keeps the title property and view creating it made.
    for (const page of bundle.pages) {
      const top = page.id === bundle.rootId;
      const placed = {
        workspaceId,
        id: ids.get(page.id)!,
        parentId: page.parentId ? ids.get(page.parentId)! : parentId,
        title: top ? rootTitle : page.title,
        ...(top && input.teamspaceId !== undefined ? { teamspaceId: input.teamspaceId } : {}),
      };
      const properties = remap(page.properties, ids);
      const database = databases.get(page.id);
      if (!database) {
        await ctx.exec("doc.create", { ...placed, properties });
        continue;
      }
      const made = (await ctx.exec("database.create", placed)) as DatabaseDefinition;
      const title = database.definition.properties.find((p) => p.type === "title");
      const madeTitle = made.properties.find((p) => p.type === "title");
      if (title && madeTitle) ids.set(title.id, madeTitle.id);
      const view = database.definition.views[0];
      if (view && made.views[0]) ids.set(view.id, made.views[0].id);
      if (Object.keys(properties).length > 0) {
        await ctx.exec("doc.setProperties", { id: placed.id, set: properties, unset: [] });
      }
    }
    // Schemas once every collection exists, so relations and rollups can name any of them.
    for (const database of bundle.databases) {
      await ctx.exec("database.setDefinition", {
        id: ids.get(database.id)!,
        definition: remap(database.definition, ids),
      });
    }
    const targets = linkTargets(bundle.pages, bundle.rootId, rootTitle, ids);
    for (const page of bundle.pages) {
      if (!page.markdown.trim()) continue;
      await ctx.exec("doc.updateBody", {
        id: ids.get(page.id)!,
        markdown: rewriteLinks(page.markdown, targets),
      });
    }
    const document = await requireLive(ctx.tx, ids.get(bundle.rootId)!);
    return { document, documents: bundle.pages.length };
  },
};

// `title`, or `title 2`, `title 3` … when a page beside it has that title (case-insensitively),
// so a link to the copy's path finds it alone.
export function uniqueTitle(title: string, taken: readonly string[]): string {
  const keys = new Set(taken.map(linkKey));
  let name = title;
  for (let n = 2; keys.has(linkKey(name)); n++) name = `${title} ${n}`;
  return name;
}

// A new id for every id the template holds: its pages, and the properties, options and views of
// its collections (every UUID their definitions name).
export function freshIds(bundle: TemplateBundle, uuid: () => string): Map<string, string> {
  const ids = new Map<string, string>();
  const add = (id: string) => {
    if (!ids.has(id)) ids.set(id, uuid());
  };
  for (const page of bundle.pages) add(page.id);
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      if (isUuid(value)) add(value);
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  for (const database of bundle.databases) walk(database.definition);
  return ids;
}

// A copy of `value` with every string that is one of the template's ids replaced by its new id
// (relation values, property and view references, a relation's collection). Keys stay: row
// values are keyed by property key, never by id.
export function remap<T>(value: T, ids: ReadonlyMap<string, string>): T {
  if (typeof value === "string") return (ids.get(value) ?? value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => remap(v, ids)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, remap(v, ids)])) as T;
  }
  return value;
}

// `from`: a page's path in the template, which its links name; `path`: the copy's (its top page
// titled as installed); `id`: the copy's id.
export type LinkTarget = { from: string[]; path: string[]; id: string };

// Where each page of the template ends up.
export function linkTargets(
  pages: readonly TemplatePage[],
  rootId: string,
  rootTitle: string,
  ids: ReadonlyMap<string, string>,
): Map<string, LinkTarget> {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const pathOf = (id: string, top: string): string[] => {
    const page = byId.get(id)!;
    const title = id === rootId ? top : page.title;
    return page.parentId && byId.has(page.parentId)
      ? [...pathOf(page.parentId, top), title]
      : [title];
  };
  const root = byId.get(rootId)?.title ?? rootTitle;
  return new Map(
    pages.map((p) => [
      p.id,
      { from: pathOf(p.id, root), path: pathOf(p.id, rootTitle), id: ids.get(p.id)! },
    ]),
  );
}

// Characters that end or split a wiki-link target.
const UNSAFE = /[/\\[\]|#^]/;
// `[[Target]]`, `[[Target#Heading|alias]]`, `![[Books.base#View]]`.
const WIKILINK = /(!?)\[\[([^\]|#^\n]+)([#^][^\]|\n]*)?(\|[^\]\n]*)?\]\]/g;

// Points links to the template's own pages at the copies, by their path from the copy's top page
// (a path matches as a suffix, so pages elsewhere with the same titles do not take the link). A
// link names a page of the template by id, by title or by the end of its path in the template;
// one that names several, or none, is left as written. Templates link with wiki links (the folder
// format's default); Markdown links are left as written.
export function rewriteLinks(markdown: string, targets: ReadonlyMap<string, LinkTarget>): string {
  const all = [...targets.entries()];
  const find = (written: string): { target: LinkTarget; base: boolean; byId?: true } | null => {
    const raw = written.trim();
    const byId = isUuid(raw.toLowerCase()) ? targets.get(raw.toLowerCase()) : undefined;
    if (byId) return { target: byId, base: false, byId: true };
    const base = /\.base$/i.test(raw);
    const path = raw
      .replace(/\.(md|base)$/i, "")
      .split("/")
      .map(linkKey);
    const matches = all.filter(([, t]) => {
      if (t.from.length < path.length) return false;
      const tail = t.from.slice(-path.length).map(linkKey);
      return tail.every((s, i) => s === path[i]);
    });
    return matches.length === 1 ? { target: matches[0]![1], base } : null;
  };
  return markdown.replace(
    WIKILINK,
    (
      match,
      bang: string,
      written: string,
      anchor: string | undefined,
      alias: string | undefined,
    ) => {
      const found = find(written);
      if (!found) return match;
      const { target, base } = found;
      const safe = target.path.every((s) => !UNSAFE.test(s) && s !== "." && s !== "..");
      // An id cannot carry `.base`: a collection is embedded by its page's id instead.
      const name = safe ? `${target.path.join("/")}${base ? ".base" : ""}` : target.id;
      // A link without an alias keeps showing the text it had (a link by id: the title).
      const shown = found.byId ? target.path.at(-1)! : written.trim().replace(/\.(md|base)$/i, "");
      const label = alias ?? (bang ? "" : `|${shown}`);
      return `${bang}[[${name}${anchor ?? ""}${label}]]`;
    },
  );
}
