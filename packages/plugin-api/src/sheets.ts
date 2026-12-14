// Sheets: databases whose rows are records (`config.rows: "records"`, see @lydie/contract). The
// page view asks these to leave out what a sheet and its rows do not have: the page head on a
// sheet, the body on a row.
import { useDatabaseIndex, useIsDatabaseKind } from "./database-index.ts";

export function useSheetIds(enabled = true): ReadonlySet<string> {
  return useDatabaseIndex(enabled).sheets;
}

export function useIsSheet(id: string | null | undefined): boolean {
  return useIsDatabaseKind(id, "sheet");
}
