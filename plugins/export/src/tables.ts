// A collection's view as a plain table, for a page that leaves the app: the view's visible
// properties in order, a row per page as the view sorts and filters them (groups flattened), each
// value as the table copies it, and the view's summaries under them.
import type { AppApi, Backend } from "@lydie/plugin-api";
import {
  relatedRows,
  rowValue,
  summarize,
  valueText,
  visibleColumns,
} from "@lydie/plugin-api/databases";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  DatabaseViewParams,
  ViewRow,
} from "@lydie/plugin-api/databases";

const PAGE = 1000;

export function parseBaseTarget(target: string): { name: string; view: string | null } | null {
  const m = /^(.+?)\.base(?:#(.*))?$/i.exec(target.trim());
  if (!m) return null;
  return { name: m[1]!.split("/").at(-1)!.trim(), view: m[2]?.trim() || null };
}

export async function readRows(
  backend: Pick<Backend, "query">,
  definition: DatabaseDefinition,
  view: DatabaseView,
  extra: Partial<DatabaseViewParams> = {},
): Promise<ViewRow[]> {
  const out: ViewRow[] = [];
  const seen = new Set<string>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await backend.query("database.view", {
      databaseId: definition.database.id,
      viewId: view.id,
      view: { config: { groupBy: null, subGroupBy: null } },
      ...extra,
      window: { offset, limit: PAGE },
    });
    let rows = 0;
    for (const item of page) {
      if (item.kind !== "row") continue;
      rows++;
      if (seen.has(item.row.id)) continue;
      seen.add(item.row.id);
      out.push(item.row);
    }
    if (rows < PAGE) return out;
  }
}

const isNumeric = (property: DatabaseProperty, rows: readonly ViewRow[]) =>
  property.type === "number" ||
  ((property.type === "formula" || property.type === "rollup") &&
    rows.length > 0 &&
    rows.every((row) => {
      const value = rowValue(property, row);
      return value === null || value === undefined || typeof value === "number";
    }));

export function tableHtml(
  definition: DatabaseDefinition,
  view: DatabaseView,
  rows: readonly ViewRow[],
  escape: (text: string) => string,
  caption: string | null,
): string {
  const properties = visibleColumns(definition, view)
    .map((c) => c.property)
    .filter((p) => p.type !== "button");
  const numeric = new Set(properties.filter((p) => isNumeric(p, rows)).map((p) => p.id));
  const cls = (p: DatabaseProperty) => (numeric.has(p.id) ? ' class="number"' : "");
  const head = properties.map((p) => `<th${cls(p)}>${escape(p.name)}</th>`).join("");
  const title = caption ? `<p class="collection-title">${escape(caption)}</p>` : "";
  if (!rows.length) {
    return `<div class="collection">${title}<p class="collection-empty">No pages</p></div>`;
  }
  const body = rows
    .map(
      (row) =>
        `<tr>${properties
          .map(
            (p) =>
              `<td${cls(p)}>${escape(valueText(p, rowValue(p, row), relatedRows(p, row)))}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("");
  const summaries = view.config.summaries ?? {};
  const foot = properties.some((p) => summaries[p.id])
    ? `<tfoot><tr>${properties
        .map((p) => {
          const name = summaries[p.id];
          if (!name) return "<td></td>";
          return `<td${cls(p)}><span class="summary-name">${escape(name)}</span>${escape(summarize(name, p, rows))}</td>`;
        })
        .join("")}</tr></tfoot>`
    : "";
  return `<div class="collection">${title}<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></div>`;
}

// The table for `![[Tasks.base]]` or `![[Tasks.base#View]]` written on page `sourceId`; null
// when the target is no collection here, or names a chart.
export async function embeddedTable(
  app: Pick<AppApi, "backend" | "workspace" | "editor">,
  target: string,
  sourceId: string,
): Promise<string | null> {
  const parsed = parseBaseTarget(target);
  if (!parsed) return null;
  const { backend } = app;
  const [databases, links] = await Promise.all([
    backend.query("database.list", { workspaceId: app.workspace.workspaceId }),
    backend.query("doc.links", { id: sourceId }),
  ]);
  const written = target.split("#")[0]!.trim().toLowerCase();
  const linked = links.find(
    (l) => l.kind === "embed" && l.targetRef.trim().toLowerCase() === written,
  )?.target?.id;
  const name = parsed.name.toLowerCase();
  const match =
    databases.find((d) => d.id === (linked ?? name)) ??
    databases.find((d) => d.title.toLowerCase() === name);
  if (!match) return null;
  const [definition] = await backend.query("database.get", { id: match.id });
  if (!definition) return null;
  // As the page shows it: the view the embed names, else the collection's first.
  const named = parsed.view?.toLowerCase();
  const view =
    definition.views.find((v) => v.name.toLowerCase() === named) ??
    definition.views.find((v) => v.type !== "chart");
  if (!view || view.type === "chart") return null;
  const rows = await readRows(backend, definition, view, { thisPage: sourceId });
  return tableHtml(definition, view, rows, app.editor.escapeHtml, match.title || "Untitled");
}
