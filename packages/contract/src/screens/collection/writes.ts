// What the collection screens write, each through the operations.
import {
  effectiveDefault,
  groupedValues,
  groupMoveValues,
  impliedValues,
  todayIso,
} from "../../collection/index.ts";
import type { TemplateRef } from "../../collection/index.ts";
import { findOption } from "../../database/index.ts";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  GroupKey,
  ViewRow,
} from "../../database/index.ts";
import type { PropertyValue } from "../../entities.ts";
import type { Writer } from "../screen.ts";

const UNTITLED = "Untitled";

// `withoutText`: it has the template's properties only. A hosted template's text is not in this
// database, nor does the server add it.
export type CreatedRow = { withoutText: boolean };

export type NewRow = {
  // As it is shown, and whether that is not how it is saved.
  view?: DatabaseView;
  edited?: boolean;
  // Who "me" filters mean.
  me?: string;
  // Their day, for relative dates. Default: this device's.
  today?: string;
  group?: GroupKey;
  // By property id, over what the view implies.
  values?: Record<string, PropertyValue>;
  // Default: the collection's default template. Null: an empty page.
  templateId?: string | null;
};

export type RowPorts = {
  writer: Pick<Writer, "execute">;
  newId: () => string;
  // The collection's own, those in the trash left out.
  templates: () => Promise<readonly TemplateRef[]>;
  templatesHaveNoText: boolean;
};

// A page has what the view's filter and its group imply, so it shows in the view it was made in. The
// id is minted here, so the page can open at once.
export function createRow(
  ports: RowPorts,
  { database: { id: databaseId, config }, properties }: DatabaseDefinition,
  { view, edited = false, me, today = todayIso(), group, values, templateId: chosen }: NewRow = {},
) {
  const id = ports.newId();
  const create = async (): Promise<CreatedRow> => {
    const templateId =
      chosen === undefined
        ? effectiveDefault(await ports.templates(), config.defaultTemplateId)
        : chosen;
    // The operation reads the saved view, which is not the one the person sees.
    const implied =
      view && edited
        ? groupedValues(
            properties,
            [[view.config.groupBy, group]],
            impliedValues(view.config.filter, properties, {
              me: me ?? null,
              now: Date.now(),
              today,
            }),
          )
        : {};
    await ports.writer.execute("database.createRow", {
      databaseId,
      id,
      title: UNTITLED,
      ...(view && !edited ? { viewId: view.id, ...(group === undefined ? {} : { group }) } : {}),
      values: { ...implied, ...values },
      ...(templateId ? { templateId } : {}),
    });
    return { withoutText: ports.templatesHaveNoText && Boolean(templateId) };
  };
  return { id, created: create() };
}

// Values by property id; null clears one.
export async function setValues(
  writer: Pick<Writer, "execute">,
  databaseId: string,
  rowIds: string[],
  values: Record<string, PropertyValue>,
): Promise<void> {
  const set = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
  const unset = Object.keys(values).filter((id) => values[id] === null);
  await writer.execute("database.setValues", { databaseId, rowIds, set, unset });
}

export type CardMove = {
  row: Pick<ViewRow, "id" | "properties">;
  // The group it goes to, when that is another one, and the one it was in.
  group?: GroupKey;
  from?: GroupKey;
  // Its place among the pages of an unsorted view.
  beforeId?: string;
  afterId?: string;
};

// Puts a page in another group of a view, at another place, or both.
export async function moveRow(
  writer: Writer,
  { properties }: Pick<DatabaseDefinition, "properties">,
  // As it is shown, and whether that is not how it is saved.
  { view, edited }: { view: DatabaseView; edited: boolean },
  { row, group, from, beforeId, afterId }: CardMove,
  options?: { step: string },
): Promise<void> {
  const place = beforeId ? { beforeId } : afterId ? { afterId } : null;
  if (!edited || group === undefined) {
    const input = {
      rowId: row.id,
      viewId: view.id,
      ...place,
      ...(group === undefined ? {} : { group, ...(from === undefined ? {} : { fromGroup: from }) }),
    };
    await writer.execute("database.moveRow", input, options);
    return;
  }
  // The operation reads the saved view's grouping, which may not be the one the person sees.
  const values = groupMoveValues(properties, row.properties, [
    { groupBy: view.config.groupBy, key: group, from },
  ]);
  if (!values) throw new Error("Pages cannot be moved between groups of a computed property");
  const run: Parameters<Writer["transaction"]>[1] = async (ops) => {
    if (place) await ops.database.moveRow({ rowId: row.id, ...place });
    await ops.database.setValues({ databaseId: view.databaseId, rowIds: [row.id], ...values });
  };
  await writer.transaction("Move card", run, options);
}

export async function setValue(
  writer: Pick<Writer, "execute">,
  property: Pick<DatabaseProperty, "id" | "databaseId"> & Partial<Pick<DatabaseProperty, "config">>,
  rowId: string,
  value: PropertyValue,
  // The option someone asked to create for it. The value makes it, unless one was called that before.
  created?: string,
): Promise<void> {
  if (created && findOption(property.config?.options ?? [], created))
    await writer.execute("database.addOption", {
      propertyId: property.id,
      option: { name: created },
    });
  await writer.execute("database.setValues", {
    databaseId: property.databaseId,
    rowIds: [rowId],
    set: { [property.id]: value },
  });
}

export async function pressButton(
  writer: Pick<Writer, "execute">,
  propertyId: string,
  rowId: string,
): Promise<void> {
  await writer.execute("database.pressButton", { propertyId, rowId });
}
