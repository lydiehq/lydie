// A collection's views as every phone asks for them, over the shared model in ../../collection.
import {
  activeSorts,
  queriedGroups,
  titleProperty,
  visibleColumns,
  withSearch,
} from "../../collection/index.ts";
import type { ViewParams } from "../../collection/index.ts";
import { isStoredType } from "../../database/index.ts";
import type { DatabaseDefinition, DatabaseProperty, DatabaseView } from "../../database/index.ts";

// The view last open here, or the first when that one is gone.
export function openView(
  definition: DatabaseDefinition,
  chosen: string | null,
): DatabaseView | null {
  return definition.views.find((v) => v.id === chosen) ?? definition.views[0] ?? null;
}

// The date a calendar places its pages by: the view's, or the collection's first.
export function placingDate(
  { properties }: DatabaseDefinition,
  view: DatabaseView,
): DatabaseProperty | undefined {
  if (view.type !== "calendar") return undefined;
  return (
    properties.find((p) => p.id === view.config.layout.calendarPropertyId) ??
    properties.find((p) => p.type === "date")
  );
}

// What every query of a view depends on besides the view.
export type Asking = {
  // Who "me" filters mean.
  me: string;
  // The day relative dates count from: a query keeps the one it was asked with.
  today: string;
};

// The query of a view drawn as a list or a board, among the pages that match `search`.
export function listParams(
  definition: DatabaseDefinition,
  view: DatabaseView,
  { me, today }: Asking,
  search = "",
): ViewParams {
  const date = placingDate(definition, view);
  const uniqueIds = definition.properties.filter((p) => p.type === "uniqueId");
  const { filter } = view.config;
  const sorts = activeSorts(view.config, definition.properties);
  const found = withSearch(filter, titleProperty(definition)?.id ?? null, search, uniqueIds);
  return {
    databaseId: view.databaseId,
    viewId: view.id,
    view: {
      config: {
        // Said in full: `view` can differ from the saved one the id names. A phone draws no lanes.
        ...queriedGroups(view, false),
        filter: found,
        sorts: date && sorts.length === 0 ? [{ propertyId: date.id, direction: "asc" }] : sorts,
      },
    },
    me,
    today,
  };
}

// Whether a page can be put in a group: a computed value cannot be set.
export function takesPages(grouping: DatabaseProperty | undefined): boolean {
  return grouping !== undefined && isStoredType(grouping.type);
}

// The properties a row shows under its title: the view's visible ones, but not what the group's
// header says already.
export function listProperties(
  definition: DatabaseDefinition,
  view: DatabaseView,
): DatabaseProperty[] {
  return visibleColumns(definition, view)
    .map((c) => c.property)
    .filter(
      (p) => p.type !== "title" && p.type !== "button" && p.id !== view.config.groupBy?.propertyId,
    );
}
