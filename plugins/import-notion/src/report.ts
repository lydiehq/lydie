// What a Notion export holds and what becomes of it, as data: the import's first pass (tree.ts) and
// a count of the blocks in the bodies, without converting or writing anything. It needs no app and
// no editor, and reads one page at a time.
import { importFileRef, skipUnattachable } from "@lydie/plugin-api/import";
import type { ImportEntry, ImportFile, ImportProgress } from "@lydie/plugin-api/import";

import { basename, dirname, extensionOf, notionIdOf, resolveHref, titleOfName } from "./names.ts";
import type { PageInfo } from "./page.ts";
import type { SourceProperty } from "./schema.ts";
import { exportEntries, isPage, readTree, stop } from "./tree.ts";
import type { Node } from "./tree.ts";

export type { PropertyFate, SourceProperty } from "./schema.ts";
export { propertyFate } from "./schema.ts";

// Blocks counted in the bodies. Synced blocks, comments and buttons are not among them: nothing in
// the HTML seen so far tells them apart. A callout's colour counts as the callout.
export const BLOCK_KINDS = {
  callout: "figure.callout",
  toggle: "details",
  toDo: "ul.to-do-list > li",
  equation: "figure.equation, .notion-text-equation-token",
  code: "pre > code",
  columns: "div.column-list",
  table: "table:not(.collection-content)",
  bookmark: "a.bookmark",
  // Something shown from the web: the export has its address.
  embed: 'figure > .source > a[href^="http"]',
  webImage: 'figure.image img[src^="http"]',
  tableOfContents: "nav.table_of_contents",
  textColor:
    'mark[class*="highlight-"]:not([class*="_background"], .highlight-default), ' +
    '[class*="block-color-"]:not([class*="_background"], [class*="block-color-default"], nav, .callout)',
  backgroundColor:
    'mark[class*="_background"]:not(.highlight-default_background), ' +
    '[class*="block-color-"][class*="_background"]:not(.block-color-default_background, .callout)',
} as const;
export type BlockKind = keyof typeof BLOCK_KINDS;

export type BlockCount = { kind: BlockKind; count: number; pages: number };

export type ReportDatabase = {
  title: string;
  // The titles of the pages it is in, from the top.
  path: string[];
  rows: number;
  // Shown in a page instead of having its own.
  inline: boolean;
  properties: (Omit<SourceProperty, "relatedTo"> & { relatedTo: string | null })[];
};

export type FileCount = {
  count: number;
  bytes: number;
  // Names the importer leaves out of every workspace, and those only a cloud workspace refuses.
  refused: string[];
  refusedInCloud: string[];
};

export type HtmlReport = {
  format: "html";
  // Pages that are not a database or a row.
  pages: number;
  rows: number;
  // How many levels of pages: 1 when nothing is in anything.
  depth: number;
  databases: ReportDatabase[];
  files: FileCount;
  blocks: BlockCount[];
  // Links to Notion pages that are not in the export.
  linksOutside: number;
  // Tables of databases that are not in the export (linked views).
  viewsOutside: number;
  // Images and files pages show that the zip does not hold.
  missingFiles: number;
  names: {
    // The longest path inside the zip, in characters, and how many pass Windows' 260.
    longestPath: number;
    overWindowsLimit: number;
    // Pages whose file name has less of the title than the page.
    cut: number;
    // Pages with the same title as another page beside them.
    sameTitle: number;
  };
  // Pages that could not be read, by path.
  unreadable: string[];
};

export type MarkdownReport = {
  format: "markdown";
  pages: number;
  // A CSV per database: its columns, without their types.
  databases: { title: string; columns: string[] }[];
  files: { count: number; bytes: number };
};

// Not an export of pages: `pdf` when it is one of PDFs.
export type UnknownReport = { format: "unknown"; pdf: boolean; files: number };

export type ExportReport = HtmlReport | MarkdownReport | UnknownReport;

export type ReportOptions = {
  onProgress?(progress: ImportProgress): void;
  signal?: AbortSignal;
};

const WINDOWS_PATH = 260;

export async function inspectNotionExport(
  files: readonly File[],
  options: ReportOptions = {},
): Promise<ExportReport> {
  options.onProgress?.({ done: 0, total: 0, label: "Opening the export" });
  return reportFromEntries(await exportEntries(files), options);
}

export async function reportFromEntries(
  entries: readonly ImportEntry[],
  options: ReportOptions = {},
): Promise<ExportReport> {
  if (entries.some(isPage)) return htmlReport(entries, options);
  if (entries.some((e) => extensionOf(e.path) === "md" && notionIdOf(stem(e)))) {
    return markdownReport(entries, options);
  }
  return {
    format: "unknown",
    pdf: entries.some((e) => extensionOf(e.path) === "pdf" && notionIdOf(stem(e)) !== null),
    files: entries.length,
  };
}

async function htmlReport(
  entries: readonly ImportEntry[],
  { onProgress, signal = new AbortController().signal }: ReportOptions,
): Promise<HtmlReport> {
  const paths = new Set(entries.map((e) => e.path));
  const blocks = new Map<BlockKind, BlockCount>();
  const notionLinks: string[] = [];
  const missing = new Set<string>();
  const unreadable: string[] = [];

  const onPage = (info: PageInfo, doc: Document) => {
    const dir = dirname(info.path);
    const body = doc.querySelector(".page-body");
    for (const [kind, selector] of Object.entries(BLOCK_KINDS) as [BlockKind, string][]) {
      const count = body?.querySelectorAll(selector).length ?? 0;
      if (!count) continue;
      const known = blocks.get(kind) ?? { kind, count: 0, pages: 0 };
      blocks.set(kind, { kind, count: known.count + count, pages: known.pages + 1 });
    }
    for (const a of doc.querySelectorAll("article a[href]")) {
      const id = notionPageOf(a.getAttribute("href")!);
      if (id) notionLinks.push(id);
    }
    const shown = doc.querySelectorAll(
      ".page-body img[src], .page-body .source > a[href], .property-row-file a[href], img.page-cover-image",
    );
    for (const el of shown) {
      const path = resolveHref(el.getAttribute("src") ?? el.getAttribute("href") ?? "", dir);
      if (path && !paths.has(path)) missing.add(path);
    }
  };
  const tree = await readTree(entries, {
    signal,
    onProgress: (p) => onProgress?.(p),
    onPage,
    warn: (_, source) => {
      if (source && paths.has(source)) unreadable.push(source);
    },
  });
  stop(signal);

  const { ordered, databases } = tree;
  const titles = new Map(ordered.map((n) => [n.id, n.title]));
  const above = (node: Node): Node[] => (node.parent ? [...above(node.parent), node.parent] : []);
  const rows = ordered.filter((n) => n.parent?.database).length;

  // A linked view lists rows that are elsewhere; when the export does not have them, the import
  // keeps the view as a plain table (body.ts, by the first row too).
  let viewsOutside = 0;
  for (const node of ordered) {
    for (const table of node.info?.inline ?? []) {
      const first = table.rows[0];
      if (first && !tree.nodeOfPath.get(first)?.parent?.database) viewsOutside++;
    }
  }

  const siblings = new Map<string, number>();
  const siblingKey = (n: Node) =>
    `${n.parent?.id ?? ""}\n${n.title.normalize("NFC").toLowerCase()}`;
  for (const n of ordered) siblings.set(siblingKey(n), (siblings.get(siblingKey(n)) ?? 0) + 1);

  for (const path of tree.fileEntries.keys()) tree.fileOf(path, null);
  return {
    format: "html",
    pages: ordered.filter((n) => !n.database && !n.parent?.database).length,
    rows,
    depth: ordered.reduce((max, n) => Math.max(max, above(n).length + 1), 0),
    databases: [...databases].map(([node, built]) => ({
      title: node.title,
      path: above(node).map((n) => n.title),
      rows: node.children.length,
      inline: node.info === null,
      properties: built.source.map((p) => ({
        ...p,
        relatedTo: p.relatedTo ? (titles.get(p.relatedTo) ?? null) : null,
      })),
    })),
    files: countFiles([...tree.files.values()]),
    blocks: (Object.keys(BLOCK_KINDS) as BlockKind[]).flatMap((kind) => blocks.get(kind) ?? []),
    linksOutside: notionLinks.filter((id) => !tree.nodes.has(id)).length,
    viewsOutside,
    missingFiles: missing.size,
    names: {
      longestPath: entries.reduce((max, e) => Math.max(max, e.path.length), 0),
      overWindowsLimit: entries.filter((e) => e.path.length > WINDOWS_PATH).length,
      cut: ordered.filter(isCut).length,
      sameTitle: ordered.filter((n) => siblings.get(siblingKey(n))! > 1).length,
    },
    unreadable,
  };
}

const stem = (entry: ImportEntry) => basename(entry.path).replace(/\.[a-z0-9]+$/i, "");

// The page a link to Notion's site points at.
function notionPageOf(href: string): string | null {
  if (!/^https?:\/\/(?:[\w-]+\.)*notion\.(?:so|site|com)\//i.test(href)) return null;
  return notionIdOf(
    href
      .replace(/[?#].*$/, "")
      .split("/")
      .pop() ?? "",
  );
}

// Notion cuts long titles in file names; the page itself has all of it.
function isCut(node: Node): boolean {
  if (!node.info) return false;
  const name = titleOfName(basename(node.info.path));
  return name.length >= 30 && node.title.length > name.length && node.title.startsWith(name);
}

function countFiles(files: ImportFile[]): FileCount {
  const left = (hosted: boolean) => {
    const plan = skipUnattachable({ rootTitle: "", pages: [], files, warnings: [] }, { hosted });
    const kept = new Set(plan.files.map((f) => importFileRef(f.id)));
    return files.filter((f) => !kept.has(importFileRef(f.id))).map((f) => f.name);
  };
  const refused = left(false);
  const cloud = left(true);
  for (const name of refused) cloud.splice(cloud.indexOf(name), 1);
  return {
    count: files.length,
    bytes: files.reduce((sum, f) => sum + f.size, 0),
    refused,
    refusedInCloud: cloud,
  };
}

async function markdownReport(
  entries: readonly ImportEntry[],
  { onProgress, signal }: ReportOptions,
): Promise<MarkdownReport> {
  const pages = entries.filter((e) => extensionOf(e.path) === "md" && notionIdOf(stem(e)));
  // "Tasks <id>.csv" has the view's rows and "Tasks <id>_all.csv" every row and column.
  const tables = new Map<string, ImportEntry>();
  for (const entry of entries) {
    if (extensionOf(entry.path) !== "csv") continue;
    const all = /_all$/.test(stem(entry));
    const id = notionIdOf(stem(entry).replace(/_all$/, ""));
    if (id && (all || !tables.has(id))) tables.set(id, entry);
  }
  const databases: MarkdownReport["databases"] = [];
  for (const entry of tables.values()) {
    if (signal) stop(signal);
    onProgress?.({ done: databases.length, total: tables.size, label: "Reading databases" });
    const title = titleOfName(stem(entry).replace(/_all$/, "")) || "Untitled";
    databases.push({ title, columns: firstRecord(await entry.text()) });
  }
  const listed = new Set([...pages, ...tables.values()]);
  const files = entries.filter(
    (e) => !listed.has(e) && !["csv", "html"].includes(extensionOf(e.path)),
  );
  return {
    format: "markdown",
    pages: pages.length,
    databases,
    files: { count: files.length, bytes: files.reduce((sum, f) => sum + f.size, 0) },
  };
}

// The first record of a CSV file: its column names.
function firstRecord(csv: string): string[] {
  const out: string[] = [];
  const field = /(?:"((?:[^"]|"")*)"|([^,\r\n]*))(,|\r?\n|$)/y;
  field.lastIndex = csv.startsWith("﻿") ? 1 : 0;
  for (let m = field.exec(csv); m; m = field.exec(csv)) {
    out.push((m[1]?.replaceAll('""', '"') ?? m[2] ?? "").trim());
    if (m[3] !== ",") break;
  }
  return out.filter(Boolean);
}
