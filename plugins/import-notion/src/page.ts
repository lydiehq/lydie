// What the first pass keeps of a page of Notion's HTML export: its title, icon and cover, a
// database row's properties, a database's table, and the order its sub-pages are shown in. Bodies
// are converted in a second pass (body.ts), so a large export is never in memory as a whole.
import { parseNumberText } from "@lydie/plugin-api/grid";

import {
  basename,
  dirname,
  normalizeNotionId,
  notionIdOf,
  notionPageOfUrl,
  resolveHref,
} from "./names.ts";

export type Option = { name: string; color: string };

// `path`: the export path it points at, when it points into the export.
export type CellLink = { href: string; path: string | null; text: string };

// One property of a database row, as its page shows it (`table.properties tr.property-row-<type>`),
// a table that lists the row does, or the database's CSV. The page knows the type; a table shows
// some of them; a CSV has only text.
export type PropertyCell = {
  name: string;
  from: "page" | "table" | "csv";
  // Notion's type: text, number, select, multi_select, status, date, person, file, checkbox, url,
  // email, phone_number, formula, relation, rollup, created_time, created_by, last_edited_time,
  // last_edited_by, auto_increment_id, …; "" when nothing says it.
  type: string;
  // Line breaks kept.
  text: string;
  options: Option[];
  checked: boolean | null;
  links: CellLink[];
  times: { text: string; datetime: string | null }[];
  people: string[];
};

// A row as a database's table lists it.
export type TableRow = {
  // Its page in the export, or null when the export left it out.
  path: string | null;
  // Notion's id of the page (32 hex).
  id: string | null;
  title: string;
  cells: PropertyCell[];
};

// A database's table (the full page of a database, or an inline one in a page's body).
export type CollectionTable = {
  // The block's id: the database's own where it lives, another one for a linked view of it.
  id: string | null;
  // The title above an inline database's table, when it shows one.
  title: string | null;
  titleName: string | null;
  // The other columns, in order. `hint` is the type icon's name.
  columns: { name: string; hint: string | null }[];
  rows: TableRow[];
};

// What a page shows that is a page of its own: a sub-page, or the body's `table`th inline database.
export type ShownPage = { path: string } | { table: number };

export type PageInfo = {
  path: string;
  title: string;
  icon: string | null;
  cover: { url: string } | { path: string } | null;
  description: string;
  // A database row's properties; null for other pages.
  properties: PropertyCell[] | null;
  // The page is a database (its table instead of a body).
  collection: CollectionTable | null;
  // Inline databases in the body, in order (their rows are in a folder of their own, with no
  // page; an empty one has no folder at all).
  inline: CollectionTable[];
  // Sub-pages and inline databases, in the order shown.
  order: ShownPage[];
  // Sub-pages it shows that the export left out.
  missing: number;
  // Folders beside the page that its links and images lead into: where its sub-pages may be.
  folders: string[];
};

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();

// A link to a page, and a row's title, start with the page's icon (`<span class="icon">‼️</span>`),
// which is not part of the title the CSV and other links have.
function titleText(node: Element | null | undefined): string {
  if (!node?.querySelector(".icon")) return text(node);
  const copy = node.cloneNode(true) as Element;
  for (const icon of copy.querySelectorAll(".icon")) icon.remove();
  return text(copy);
}

export function optionsOf(cell: Element): Option[] {
  const out: Option[] = [];
  for (const el of cell.querySelectorAll(".selected-value, .status-value")) {
    const name = text(el);
    if (!name) continue;
    const color = /(?:select|status)-value-color-([a-z]+)/.exec(el.className)?.[1] ?? "default";
    out.push({ name, color });
  }
  return out;
}

// Text whose line breaks matter: a text property's.
function linesOf(node: Element): string {
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeName === "BR") out += "\n";
    else if (n.nodeType === 3) out += n.textContent ?? "";
    else if ((n as Element).classList?.contains("icon")) return;
    else n.childNodes.forEach(walk);
  };
  walk(node);
  return out
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .trim();
}

function readCell(
  name: string,
  type: string,
  from: PropertyCell["from"],
  cell: Element,
  dir: string,
): PropertyCell {
  const links = [...cell.querySelectorAll("a[href]")].map((a) => {
    const href = a.getAttribute("href") ?? "";
    return { href, path: resolveHref(href, dir), text: titleText(a) };
  });
  const checkbox = cell.querySelector(".checkbox");
  const users = [...cell.querySelectorAll(".user")].map((u) => text(u)).filter(Boolean);
  return {
    name,
    type,
    from,
    text: linesOf(cell),
    options: optionsOf(cell),
    checked: checkbox ? checkbox.classList.contains("checkbox-on") : null,
    links,
    times: [...cell.querySelectorAll("time")].map((t) => ({
      text: text(t),
      datetime: t.getAttribute("datetime"),
    })),
    people: users,
  };
}

function readProperties(doc: Document, dir: string): PropertyCell[] | null {
  const table = doc.querySelector("table.properties");
  if (!table) return null;
  const cells: PropertyCell[] = [];
  for (const row of table.querySelectorAll("tr")) {
    const type = [...row.classList]
      .find((c) => c.startsWith("property-row-"))
      ?.slice("property-row-".length);
    const head = row.querySelector("th");
    const value = row.querySelector("td");
    const name = text(head);
    if (!name || !value) continue;
    cells.push(readCell(name, type ?? "text", "page", value, dir));
  }
  return cells;
}

// The type icon of a column, which says the type of one no row has a value in: the file it is drawn
// from (`icons/burst_gray.svg`), or a class (`<svg class="typesSelect">`) in exports before 2025.
// People can pick another icon for a property, so it is only a hint.
function hintOf(th: Element): string | null {
  const src = th.querySelector("img")?.getAttribute("src") ?? "";
  const file = /\/icons\/([a-z0-9-]+?)(?:_[a-z]+)?\.svg/i.exec(src)?.[1];
  if (file) return file.toLowerCase();
  return (
    th
      .querySelector("svg")
      ?.getAttribute("class")
      ?.split(/\s+/)
      .find((c) => c.startsWith("types")) ?? null
  );
}

const ICON_TYPES: Record<string, string> = {
  font: "title",
  description: "text",
  hashtag: "number",
  "arrow-circle-down": "select",
  list: "multi_select",
  burst: "status",
  calendar: "date",
  friends: "person",
  people: "person",
  attachment: "file",
  "checkmark-square": "checkbox",
  link: "url",
  at: "email",
  phone: "phone_number",
  function: "formula",
  formula: "formula",
  "arrow-northeast": "relation",
  search: "rollup",
  clock: "created_time",
  "user-circle": "created_by",
};

const CLASS_TYPES: [RegExp, string][] = [
  [/^title/, "title"],
  [/multi(ple)?select/, "multi_select"],
  [/status/, "status"],
  [/select/, "select"],
  [/number/, "number"],
  [/checkbox/, "checkbox"],
  [/createdby/, "created_by"],
  [/created/, "created_time"],
  [/lastedited(by|user)/, "last_edited_by"],
  [/lastedited/, "last_edited_time"],
  [/date/, "date"],
  [/person|people|user/, "person"],
  [/file|attachment/, "file"],
  [/url|link/, "url"],
  [/email/, "email"],
  [/phone/, "phone_number"],
  [/formula/, "formula"],
  [/relation/, "relation"],
  [/rollup/, "rollup"],
  [/(unique|autoincrement)id|^id$/, "auto_increment_id"],
  [/text/, "text"],
];

// The type a column's icon stands for, or null.
export function typeOfHint(hint: string | null): string | null {
  if (!hint) return null;
  if (!hint.startsWith("types")) return ICON_TYPES[hint] ?? null;
  const name = hint.toLowerCase().slice("types".length);
  return CLASS_TYPES.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

// A column's type from how its cells are written, with the icon for what they leave open. "" when
// they do not say, or say otherwise than the icon.
function typeOfCells(hint: string | null, cells: readonly PropertyCell[]): string {
  const type = typeOfHint(hint);
  const filled = cells.filter((c) => c.text || c.links.length || c.checked !== null);
  if (filled.length === 0) return type ?? "";
  if (type === "formula" || type === "rollup") return type;
  if (filled.every((c) => c.checked !== null)) return "checkbox";
  if (filled.every((c) => c.people.length > 0)) return type === "created_by" ? type : "person";
  if (filled.every((c) => c.times.length > 0)) return type === "created_time" ? type : "date";
  if (filled.every((c) => c.type === "status")) return "status";
  if (filled.every((c) => c.options.length > 0)) {
    return type === "multi_select" || filled.some((c) => c.options.length > 1)
      ? "multi_select"
      : "select";
  }
  if (type === "number") return filled.every((c) => parseNumberText(c.text) !== null) ? type : "";
  if (type === "relation" || type === "file") {
    return filled.every((c) => c.links.length > 0) ? type : "";
  }
  const plain = ["text", "url", "email", "phone_number", "auto_increment_id"];
  return type && plain.includes(type) ? type : "";
}

function readCollection(table: Element, dir: string): CollectionTable {
  const heads = [...table.querySelectorAll("thead th")].map((th) => ({
    name: text(th),
    hint: hintOf(th),
  }));
  const trs = [...table.querySelectorAll("tbody tr")];
  // Views can put the title anywhere, not only first.
  const marked = trs[0] ? [...trs[0].children].findIndex((td) => td.matches(".cell-title")) : -1;
  const hinted = heads.findIndex((h) => typeOfHint(h.hint) === "title");
  const titleAt = marked >= 0 ? marked : hinted;
  const rows: TableRow[] = [];
  for (const tr of trs) {
    const tds = [...tr.children];
    const link = tr.querySelector("td.cell-title a[href], a[href]");
    const href = link?.getAttribute("href") ?? "";
    const path = href ? resolveHref(href, dir) : null;
    rows.push({
      path,
      id:
        normalizeNotionId(tr.id) ??
        (path ? notionIdOf(basename(path)) : notionPageOfUrl(href)) ??
        null,
      title: titleText(titleAt >= 0 ? tds[titleAt] : link),
      cells: heads.flatMap((head, i) =>
        i !== titleAt && head.name && tds[i]
          ? [
              readCell(
                head.name,
                tds[i].querySelector(".status-value") ? "status" : "",
                "table",
                tds[i],
                dir,
              ),
            ]
          : [],
      ),
    });
  }
  for (const head of heads) {
    const cells = rows.flatMap((row) => row.cells.filter((c) => c.name === head.name));
    const type = typeOfCells(head.hint, cells);
    for (const cell of cells) cell.type = type;
  }
  const wrapper = table.closest("div.collection-content");
  return {
    id: normalizeNotionId(wrapper?.id ?? ""),
    title: text(wrapper?.querySelector(".collection-title")) || null,
    titleName: heads[titleAt]?.name || null,
    columns: heads.filter((h, i) => i !== titleAt && h.name),
    rows,
  };
}

// The table of a page that is a database: the page has no `.page-body` (exports before 2025), or
// one with nothing but the table, without the box and title of an inline database.
export function ownTable(article: ParentNode): Element | null {
  const body = article.querySelector(".page-body");
  const table = (body ?? article).querySelector("table.collection-content");
  if (!table || !body) return table;
  if (table.closest("div.collection-content")) return null;
  const alone = [...body.children].every(
    (el) => el.contains(table) || (!text(el) && !el.querySelector("img, table, figure")),
  );
  return alone ? table : null;
}

// The tables of the inline databases in a body, in order.
export function inlineTables(body: ParentNode): Element[] {
  return [...body.querySelectorAll("table.collection-content")];
}

// A page of the export as a document. Stylesheet links go first: they are not content, and a DOM
// that loads them (happy-dom in tests) would try to.
export function parsePage(html: string): Document {
  return new DOMParser().parseFromString(html.replace(/<link\b[^>]*>/gi, ""), "text/html");
}

export function readPage(path: string, html: string): PageInfo {
  const doc = parsePage(html);
  const dir = dirname(path);
  const article = doc.querySelector("article") ?? doc.body;
  const body = article.querySelector(".page-body");
  const header = article.querySelector("header");

  const title = text(doc.querySelector("title")) || text(header?.querySelector(".page-title"));
  const iconEl = header?.querySelector(".page-header-icon .icon");
  const icon =
    iconEl && iconEl.tagName !== "IMG"
      ? iconEl.getAttribute("data-emoji") || text(iconEl) || null
      : null;
  const coverSrc = header?.querySelector("img.page-cover-image")?.getAttribute("src") ?? null;
  const coverPath = coverSrc ? resolveHref(coverSrc, dir) : null;
  const cover = coverPath
    ? { path: coverPath }
    : coverSrc && /^https?:/.test(coverSrc)
      ? { url: coverSrc }
      : null;

  const own = ownTable(article);
  const collection = own ? readCollection(own, dir) : null;
  const tables = body && !own ? inlineTables(body) : [];

  const order: ShownPage[] = [];
  let missing = 0;
  for (const el of body?.querySelectorAll(
    "figure.link-to-page a[href], table.collection-content",
  ) ?? []) {
    if (el.tagName !== "A") {
      const index = tables.indexOf(el);
      if (index >= 0) order.push({ table: index });
      continue;
    }
    const href = el.getAttribute("href") ?? "";
    const target = resolveHref(href, dir);
    if (target) order.push({ path: target });
    else if (notionPageOfUrl(href)) missing++;
  }

  const folders = new Set<string>();
  const prefix = dir ? `${dir}/` : "";
  for (const el of article.querySelectorAll("a[href], img[src]")) {
    const target = resolveHref(el.getAttribute("href") ?? el.getAttribute("src") ?? "", dir);
    if (!target?.startsWith(prefix)) continue;
    const [folder, inside] = target.slice(prefix.length).split("/", 2);
    if (inside !== undefined) folders.add(`${prefix}${folder}`);
  }

  return {
    path,
    title,
    icon,
    cover,
    description: text(header?.querySelector(".page-description")),
    properties: readProperties(doc, dir),
    collection,
    inline: tables.map((table) => readCollection(table, dir)),
    order,
    missing,
    folders: [...folders],
  };
}
