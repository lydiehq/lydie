// A page as one HTML document: its title, the properties the person chose, and its body with
// what the editor draws live (collections, images, math) made still.
import { attachmentIdIn, userPropertyEntries } from "@lydie/plugin-api";
import type { AppApi, Attachment } from "@lydie/plugin-api";
import {
  isUuid,
  pageRowViewParams,
  relatedRows,
  rowValue,
  valueText,
} from "@lydie/plugin-api/databases";

import { EXPORT_CSS, sheetCss } from "./stylesheet.ts";
import { embeddedTable, parseBaseTarget, readRows, tableHtml } from "./tables.ts";

export type Paper = "a4" | "letter";

export type PageProperty = { id: string; name: string; text: string };

export type ExportPage = {
  id: string;
  title: string;
  markdown: string;
  // Those with a value, in the page's order.
  properties: PageProperty[];
  // The collection the page is in: what its remembered choice of properties is kept under.
  collectionId: string | null;
  // A collection's own page: its first view as a table, under the body.
  collection: string | null;
};

type App = Pick<AppApi, "backend" | "workspace" | "editor">;

function plain(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(plain).filter(Boolean).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export async function readPage(app: App, id: string): Promise<ExportPage | null> {
  const { backend } = app;
  const [got] = await backend.query("doc.get", { id, includeBody: true });
  if (!got) return null;
  const { document, body } = got;
  const [own] = await backend.query("database.get", { id });
  const [parent] = document.parentId
    ? await backend.query("database.get", { id: document.parentId })
    : [];
  let properties: PageProperty[] = [];
  if (parent) {
    const items = await backend.query("database.view", pageRowViewParams(parent, document));
    const row = items.find((item) => item.kind === "row")?.row;
    if (row) {
      properties = parent.properties
        .filter((p) => p.type !== "title" && p.type !== "button")
        .map((p) => ({
          id: p.id,
          name: p.name,
          text: valueText(p, rowValue(p, row), relatedRows(p, row)),
        }));
    }
  } else {
    properties = userPropertyEntries(document.properties).map(([key, value]) => ({
      id: key,
      name: key,
      text: plain(value),
    }));
  }
  let collection: string | null = null;
  if (own) {
    const view = own.views.find((v) => v.type !== "chart");
    if (view) {
      collection = tableHtml(
        own,
        view,
        await readRows(backend, own, view),
        app.editor.escapeHtml,
        null,
      );
    }
  }
  return {
    id,
    title: document.title || "Untitled",
    markdown: body?.markdown ?? "",
    properties: properties.filter((p) => p.text.trim() !== ""),
    collectionId: parent?.database.id ?? null,
    collection,
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

// Where each image or file the body names loads from once the page is outside the app: the
// file's bytes inline when they are on this device, else its link. Names that are no attachment
// are left as written.
async function resolveAssets(
  app: App,
  pageId: string,
  sources: ReadonlySet<string>,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (!sources.size) return out;
  const { backend } = app;
  const list = await backend.query("attachment.list", { workspaceId: app.workspace.workspaceId });
  const byId = new Map(list.map((a) => [a.id, a]));
  const named = (name: string): Attachment | undefined => {
    const wanted = name.split("/").pop()!.toLowerCase();
    const same = list.filter((a) => a.filename.toLowerCase() === wanted && !a.deletedAt);
    return same.find((a) => a.documentId === pageId) ?? same[0];
  };
  await Promise.all(
    [...sources].map(async (src) => {
      const text = src.trim();
      const id = isUuid(text) ? text : attachmentIdIn(text);
      const attachment = id
        ? byId.get(id)
        : /^[a-z][a-z\d+.-]*:/i.test(text)
          ? undefined
          : named(text);
      if (!attachment) return;
      const bytes = await backend.attachments.read?.(attachment.id).catch(() => null);
      if (bytes) {
        out.set(src, `data:${attachment.contentType};base64,${base64(bytes)}`);
        return;
      }
      out.set(src, await backend.attachments.url(attachment.id).catch(() => null));
    }),
  );
  return out;
}

// An embed's target as written: `Tasks.base#Board` is parsed into a target and a heading.
function embedTarget(attrs: Record<string, unknown>): string {
  const target = String(attrs.target ?? "");
  return typeof attrs.heading === "string" && attrs.heading ? `${target}#${attrs.heading}` : target;
}

const mathKey = (latex: string, display: boolean) => `${display ? "block" : "inline"}:${latex}`;

// The body as HTML. Two passes over the same document: the first finds what has to be fetched or
// typeset, the second writes it in.
export async function renderBody(app: App, page: ExportPage): Promise<string> {
  const { editor } = app;
  const math = new Map<string, { latex: string; display: boolean }>();
  const bases = new Set<string>();
  const assets = new Set<string>();
  editor.toHtml(page.markdown, {
    override(node) {
      if (node.type === "mathInline" || node.type === "mathBlock") {
        const display = node.type === "mathBlock";
        math.set(mathKey(node.text, display), { latex: node.text, display });
      } else if (node.type === "embed") {
        const target = embedTarget(node.attrs);
        if (parseBaseTarget(target)) bases.add(target);
        else assets.add(String(node.attrs.target ?? ""));
      } else if (node.type === "image") {
        assets.add(String(node.attrs.src ?? ""));
      }
      return undefined;
    },
  });
  const [typeset, tables, urls] = await Promise.all([
    Promise.all(
      [...math].map(async ([key, m]) => [key, await editor.mathHtml(m.latex, m.display)] as const),
    ).then((entries) => new Map(entries)),
    Promise.all(
      [...bases].map(
        async (target) => [target, await embeddedTable(app, target, page.id)] as const,
      ),
    ).then((entries) => new Map(entries)),
    resolveAssets(app, page.id, assets),
  ]);
  return editor.toHtml(page.markdown, {
    resolveAsset: (src) => urls.get(src),
    override(node) {
      if (node.type === "mathInline") {
        const html = typeset.get(mathKey(node.text, false));
        return html === undefined ? undefined : `<span class="math-inline">${html}</span>`;
      }
      if (node.type === "mathBlock") {
        const html = typeset.get(mathKey(node.text, true));
        return html === undefined ? undefined : `<div class="math-block">${html}</div>`;
      }
      if (node.type === "embed") {
        return tables.get(embedTarget(node.attrs)) ?? undefined;
      }
      return undefined;
    },
  });
}

export type Layout = {
  title: boolean;
  // Ids of the properties to show.
  properties: readonly string[];
};

// What goes inside `.lydie-export`.
export function pageFragment(
  page: ExportPage,
  body: string,
  layout: Layout,
  escape: (text: string) => string,
): string {
  const shown = page.properties.filter((p) => layout.properties.includes(p.id));
  const properties = shown.length
    ? `<dl class="page-properties">${shown
        .map((p) => `<dt>${escape(p.name)}</dt><dd>${escape(p.text)}</dd>`)
        .join("")}</dl>`
    : "";
  const title = layout.title ? `<h1 class="page-title">${escape(page.title)}</h1>` : "";
  return `${title}${properties}${body}${page.collection ?? ""}`;
}

export const DEFAULT_MARGIN_MM = 18;

// A file that stands on its own. `sheet`: the paper for a browser's printing, and a page-like
// frame on screen; without it, only the content (the desktop app's PDF sets paper and margins).
export function standaloneHtml(
  fragment: string,
  title: string,
  escape: (text: string) => string,
  sheet: { paper: Paper } | null,
): string {
  const screen = sheet
    ? `@media screen { body { background: #f4f4f5; } .lydie-export { max-width: ${sheet.paper === "a4" ? "210mm" : "8.5in"}; margin: 2rem auto; padding: ${DEFAULT_MARGIN_MM}mm; box-shadow: 0 1px 4px rgb(0 0 0 / 0.12); } }`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
body { margin: 0; }
${sheet ? sheetCss(sheet.paper, DEFAULT_MARGIN_MM) : ""}
${screen}
${EXPORT_CSS}
</style>
</head>
<body>
<main class="lydie-export">${fragment}</main>
</body>
</html>
`;
}

// The page as a Markdown file: the chosen properties as frontmatter, then the body as it is.
export function markdownFile(page: ExportPage, layout: Layout): string {
  const shown = page.properties.filter((p) => layout.properties.includes(p.id));
  const head = shown.length
    ? `---\n${shown.map((p) => `${JSON.stringify(p.name)}: ${JSON.stringify(p.text)}`).join("\n")}\n---\n\n`
    : "";
  const title = layout.title ? `# ${page.title}\n\n` : "";
  return `${head}${title}${page.markdown}`;
}

// "<Title>.<ext>", without what a file name cannot have.
export function fileName(title: string, extension: string): string {
  const name = (title.trim() || "Untitled")
    .replace(/[\\/:*?"<>|]|\p{Cc}/gu, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return `${name}.${extension}`;
}
