import type { PropertyValue } from "@lydie/plugin-api/databases";
// CSV and TSV files as an import plan (Settings → Import and export): each file a collection
// under the import's page, its lines pages with values. `runImport` writes it.
import { newImportId } from "@lydie/plugin-api/import";
import type { ImportPage, ImportPlan, ImportWarning } from "@lydie/plugin-api/import";

import { tableFromText, titleFromFileName } from "./table-import.ts";

export async function csvImportPlan(files: readonly File[]): Promise<ImportPlan> {
  const pages: ImportPage[] = [];
  const warnings: ImportWarning[] = [];
  for (const file of files) {
    const table = tableFromText(await file.text());
    if (table.rows.length === 0) {
      warnings.push({ source: file.name, message: "No lines under the first one: left out." });
      continue;
    }
    const id = newImportId();
    const properties = table.properties.map((p) => ({ id: newImportId(), ...p }));
    pages.push({
      id,
      parentId: null,
      title: titleFromFileName(file.name),
      markdown: "",
      database: { titleName: table.titleName, properties },
    });
    for (const row of table.rows) {
      const values: Record<string, PropertyValue> = {};
      row.values.forEach((value, i) => {
        if (value !== null) values[properties[i]!.id] = value;
      });
      pages.push({ id: newImportId(), parentId: id, title: row.title, markdown: "", values });
    }
  }
  if (pages.length === 0) throw new Error("None of the files has a table to import.");
  return { rootTitle: "CSV", pages, files: [], warnings };
}
