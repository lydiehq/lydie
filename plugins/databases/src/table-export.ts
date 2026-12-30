// A view as a CSV file: its visible properties in order, a line per page as the view sorts and
// filters them (groups flattened), each value as the table copies it. RFC 4180, CRLF, with a BOM
// so Excel reads it as UTF-8.
import { cutText } from "@lydie/plugin-api";
import type { AppApi, Backend } from "@lydie/plugin-api";
import type {
  DatabaseDefinition,
  DatabaseView,
  DatabaseViewParams,
  ViewRow,
} from "@lydie/plugin-api/databases";
import { queriedGroups, visibleColumns } from "@lydie/plugin-api/databases";
import type { Matrix } from "@lydie/plugin-api/grid";

import { notifyError } from "./notify.ts";
import { mergeOverlay } from "./overlay.ts";
import type { ViewOverlay } from "./overlay.ts";
import { cellText } from "./table/cell-values.ts";

const BOM = "﻿";
const PAGE = 1000;

function quoteField(text: string): string {
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(matrix: Matrix): string {
  return matrix.map((row) => row.map(quoteField).join(",")).join("\r\n") + "\r\n";
}

// The header line and a line per page.
export function viewMatrix(
  definition: DatabaseDefinition,
  view: DatabaseView,
  rows: readonly ViewRow[],
): string[][] {
  const properties = visibleColumns(definition, view).map((c) => c.property);
  return [
    properties.map((p) => p.name),
    ...rows.map((row) => properties.map((p) => cellText(p, row))),
  ];
}

export function csvFile(matrix: Matrix): string {
  return BOM + toCsv(matrix);
}

// "<Collection> - <View>.csv", without what a file name cannot have.
export function csvFileName(collection: string, view: string): string {
  const name = `${collection.trim() || "Untitled"} - ${view.trim() || "View"}`
    .replace(/[\\/:*?"<>|]|\p{Cc}/gu, "-")
    .replace(/\s+/g, " ")
    .trim();
  return `${cutText(name, 200)}.csv`;
}

// Every page of the view with the overlay on top, in its order, read in pages of 1,000. A page in
// several groups (a multi-select grouping) is written once.
export async function readViewRows(
  backend: Pick<Backend, "query">,
  definition: DatabaseDefinition,
  view: DatabaseView,
  overlay: ViewOverlay,
): Promise<ViewRow[]> {
  // A calendar never groups, but keeps the grouping (and its hidden groups) of the view it was before.
  const config =
    view.type === "calendar"
      ? { ...overlay, groupBy: null, subGroupBy: null }
      : {
          ...overlay,
          ...queriedGroups({ type: view.type, config: mergeOverlay(view.config, overlay) }, true),
        };
  const params: DatabaseViewParams = {
    databaseId: definition.database.id,
    viewId: view.id,
    view: { config },
  };
  const out: ViewRow[] = [];
  const seen = new Set<string>();
  for (let offset = 0; ; offset += PAGE) {
    const page = await backend.query("database.view", {
      ...params,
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

// The file for a view as this device shows it (the saved view with its personal changes).
export async function viewCsv(
  backend: Pick<Backend, "query">,
  definition: DatabaseDefinition,
  saved: DatabaseView,
  overlay: ViewOverlay,
): Promise<{ name: string; content: string; pages: number }> {
  const view = { ...saved, config: mergeOverlay(saved.config, overlay) };
  const rows = await readViewRows(backend, definition, saved, overlay);
  const [doc] = await backend.query("doc.get", { id: definition.database.id });
  return {
    name: csvFileName(doc?.document.title ?? "", saved.name),
    content: csvFile(viewMatrix(definition, view, rows)),
    pages: rows.length,
  };
}

// Reads the view and saves the file where the person picks (a download in a browser).
export async function saveViewCsv(
  app: AppApi,
  definition: DatabaseDefinition,
  saved: DatabaseView,
  overlay: ViewOverlay,
): Promise<void> {
  try {
    const file = await viewCsv(app.backend, definition, saved, overlay);
    const done = await app.saveFile({
      defaultName: file.name,
      content: file.content,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (done)
      app.notify({
        title: "Exported as CSV",
        description: `${file.name} · ${file.pages} ${file.pages === 1 ? "page" : "pages"}`,
        kind: "success",
      });
  } catch (error) {
    notifyError(app, "Could not export the view")(error);
  }
}
