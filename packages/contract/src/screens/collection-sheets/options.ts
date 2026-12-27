import {
  allColumns,
  canGroupBy,
  groupEntries,
  groupLabel,
  isDateGrouping,
  movedColumns,
  moveGroup,
  needsValue,
  opLabel,
  optionsOf,
  parseNumberInput,
  RELATIVE_DATES,
  showGroup,
  visibleColumns,
  withColumn,
  withOrder,
} from "../../collection/index.ts";
import type {
  DatabaseProperty,
  DatabaseView,
  FilterOp,
  FilterScalar,
  GroupBy,
  GroupKey,
  Sort,
} from "../../database/index.ts";
import { sortable } from "../../database/index.ts";
import { sectionId } from "../collection/body.ts";
import { saveForEveryone } from "../collection/choices.ts";
import type { Personal } from "../collection/choices.ts";
import {
  canFilter,
  conditionOf,
  conditionValues,
  entryText,
  filterEntries,
  filterKind,
  hasValue,
  offeredOps,
  singleOp,
  sortText,
  takesEntry,
  toggledValue,
  withEntry,
} from "../collection/filter.ts";
import { createViewReader } from "../collection/list.ts";
import { listParams } from "../collection/query.ts";
import { failed } from "../pages/questions.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import type {
  ViewOptionsAction,
  ViewOptionsArranged,
  ViewOptionsEffect,
  ViewOptionsPage,
  ViewOptionsState,
} from "./contract.ts";
import { sheetSource } from "./open.ts";
import type { OpenSheet, SheetPorts } from "./open.ts";

// `property`: from the head of its column, to begin with that one.
export type ViewOptionsOpen = { collection: string; view: string; property?: string };
export type ViewOptionsScreen = Screen<ViewOptionsState, ViewOptionsAction, ViewOptionsEffect>;

type Condition = {
  kind: "condition";
  key: string;
  propertyId: string;
  // Its place among the filters, and whether it is there: without a value to compare with it is not.
  index: number;
  written: boolean;
  op: FilterOp;
  values: readonly FilterScalar[];
  // Of the field, as it opened.
  text: string;
};
type Place =
  { kind: "all" | "pickSort" | "pickFilter" | "columns" | "grouping" | "property" } | Condition;

const TITLES = {
  all: "View options",
  pickSort: "Sort by",
  pickFilter: "Filter by",
  columns: "Properties",
  grouping: "Group",
};
const BUCKETS = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
] as const;
const DIRECTIONS = [
  { id: "asc", label: "Ascending" },
  { id: "desc", label: "Descending" },
] as const;
const ME: FilterScalar = { me: true };
const NO_ROWS = { offset: 0, limit: 0 };

const offer = ({ id, name, type }: DatabaseProperty) => ({ id, name, type });
const isListed = ({ type }: DatabaseView) =>
  type === "table" || type === "list" || type === "board";

export function viewOptionsScreen(
  { collection, view: viewId, property: head }: ViewOptionsOpen,
  ports: SheetPorts,
): ViewOptionsScreen {
  return createScreen<ViewOptionsState, ViewOptionsAction, ViewOptionsEffect>(
    ({ send, changed }) => {
      const source = sheetSource(ports, collection, viewId);
      // Every group there would be without an order of one's own, empty ones too.
      const every = createViewReader(ports.views);
      const first: Place = { kind: head === undefined ? "all" : "property" };
      let place: Place = first;
      let opened = 0;
      let saving = false;

      const now = (): OpenSheet | null => {
        const open = source.now();
        return typeof open === "string" ? null : open;
      };
      const ask = () => {
        const open = now();
        const groupBy = open?.view.config.groupBy;
        if (!open || !groupBy || place.kind !== "grouping") return;
        const { definition, view } = open;
        const all = { ...withOrder(groupBy, null), hideEmpty: false };
        const params = listParams(
          definition,
          { ...view, config: { ...view.config, groupBy: all } },
          ports.context.getSnapshot(),
        );
        every.ask({ ...params, window: NO_ROWS });
      };
      const go = (next: Place) => {
        place = next;
        ask();
        changed();
      };

      const change = (patch: Personal | null) => {
        const open = now();
        if (open) ports.choices.change(open.saved, patch);
      };
      const sortBy = ({ view }: OpenSheet, propertyId: string, direction: Sort["direction"]) => {
        const { sorts } = view.config;
        const next = { propertyId, direction };
        const has = sorts.some((sort) => sort.propertyId === propertyId);
        change({
          sorts: has
            ? sorts.map((sort) => (sort.propertyId === propertyId ? next : sort))
            : [...sorts, next],
        });
      };
      const unsort = ({ view }: OpenSheet, propertyId: string) =>
        change({ sorts: view.config.sorts.filter((sort) => sort.propertyId !== propertyId) });

      const openCondition = ({ view }: OpenSheet, { id, type }: DatabaseProperty, at: number) => {
        const entries = filterEntries(view.config.filter);
        const index = at === -1 ? entries.length : at;
        const entry = entries[index];
        const condition = entry?.type === "condition" ? entry : null;
        const values = condition ? conditionValues(condition) : [];
        const [value] = values;
        go({
          kind: "condition",
          key: String(++opened),
          propertyId: id,
          index,
          written: condition !== null,
          op: condition ? singleOp(condition, type) : (offeredOps(type)[0] ?? "isNotEmpty"),
          values,
          text: value === undefined || typeof value === "object" ? "" : String(value),
        });
      };
      // Writes the condition that is open; one that lost its value leaves the filter meanwhile.
      const setCondition = (next: Partial<Pick<Condition, "op" | "values">>) => {
        const open = now();
        if (!open || place.kind !== "condition") return;
        const { propertyId, index, written } = place;
        const property = open.definition.properties.find((p) => p.id === propertyId);
        if (!property) return;
        const { op, values } = { ...place, ...next };
        const condition = conditionOf(property, op, values);
        const { filter } = open.view.config;
        place = { ...place, op, values, written: condition !== null };
        if (written || condition)
          change({ filter: withEntry(filter, index, condition, written ? 1 : 0) });
        changed();
      };

      const grouping = ({ view, definition }: OpenSheet) => {
        const { groupBy } = view.config;
        const property = definition.properties.find((p) => p.id === groupBy?.propertyId);
        const { groups, isLoading } = every.getSnapshot();
        const entries =
          groupBy && property && !isLoading
            ? groupEntries(
                groupBy,
                groups.map((group) => group.key),
              )
            : [];
        const shown = entries.filter((entry) => entry.shown).map((entry) => entry.key);
        return { groupBy, property, entries, shown };
      };
      const setGroups = (make: (shown: GroupKey[], groupBy: GroupBy) => GroupKey[] | null) => {
        const open = now();
        if (!open) return;
        const { groupBy, shown } = grouping(open);
        const order = groupBy && make(shown, groupBy);
        if (groupBy && order) change({ groupBy: withOrder(groupBy, order) });
      };

      const pageOf = (open: OpenSheet): ViewOptionsPage => {
        const { definition, view } = open;
        const { properties } = definition;
        const { filter, sorts } = view.config;
        const { names, me, today } = ports.context.getSnapshot();
        const entries = filterEntries(filter);
        const named = (id: string | undefined) => properties.find((p) => p.id === id);
        switch (place.kind) {
          case "pickSort":
            return {
              kind: "properties",
              properties: properties
                .filter((p) => sortable(p.type) && !sorts.some((s) => s.propertyId === p.id))
                .map(offer),
            };
          case "pickFilter":
            return { kind: "properties", properties: properties.filter(canFilter).map(offer) };
          case "columns": {
            const columns = allColumns(definition, view);
            return {
              kind: "columns",
              columns: columns.map(({ property: { id, name, type }, visible }, i) => {
                // The title is always there, and first.
                const fixed = type === "title";
                const before = columns[i - 1];
                return {
                  id,
                  label: name,
                  type,
                  shown: visible,
                  canToggle: !fixed,
                  canMoveUp: !fixed && before !== undefined && before.property.type !== "title",
                  canMoveDown: !fixed && i < columns.length - 1,
                };
              }),
            };
          }
          case "grouping": {
            const { groupBy, property, entries: groups, shown } = grouping(open);
            const isBoard = view.type === "board";
            return {
              kind: "grouping",
              heading: isBoard ? "Columns by" : "Group by",
              nothing: isBoard ? null : { label: "Nothing", selected: !property },
              properties: properties
                .filter(canGroupBy)
                .map((each) => ({ ...offer(each), selected: each.id === property?.id })),
              buckets:
                groupBy && isDateGrouping(property)
                  ? BUCKETS.map((bucket) => ({
                      ...bucket,
                      selected: (groupBy.dateBucket ?? "month") === bucket.id,
                    }))
                  : [],
              directions:
                groupBy && property
                  ? DIRECTIONS.map((direction) => ({
                      ...direction,
                      selected: !groupBy.order && groupBy.direction === direction.id,
                    }))
                  : [],
              hidesEmpty: groupBy && property ? (groupBy.hideEmpty ?? false) : null,
              groupsHeading: isBoard ? "Columns" : "Groups",
              groups: groups.map(({ key, shown: on }, i): ViewOptionsArranged => ({
                id: sectionId(key),
                label: groupLabel(key, property),
                type: null,
                shown: on,
                // A view without groups would show nothing at all.
                canToggle: !on || shown.length > 1,
                canMoveUp: on && i > 0,
                canMoveDown: on && i < shown.length - 1,
              })),
            };
          }
          case "property": {
            const property = named(head);
            const at = entries.findIndex((e) => e.type === "condition" && e.propertyId === head);
            const entry = entries[at];
            const filters =
              property !== undefined &&
              canFilter(property) &&
              (entry !== undefined || takesEntry(filter, property.id));
            return {
              kind: "property",
              canSort: property !== undefined && sortable(property.type),
              sorted: sorts.find((sort) => sort.propertyId === head)?.direction ?? null,
              filter: !filters ? null : entry ? entryText(entry, properties, names) : "Filter",
            };
          }
          case "condition": {
            const property = named(place.propertyId);
            if (!property) break;
            const { key, op, values, text, written } = place;
            const { type } = property;
            const kind = filterKind(type);
            const choice = (value: FilterScalar, label: string, color = null) => ({
              id: JSON.stringify(value),
              label,
              color,
              selected: hasValue(values, value),
            });
            const valueOf = () => {
              if (!needsValue(op)) return { kind: "none" as const };
              if (kind === "text" || kind === "number")
                return {
                  kind: "text" as const,
                  text,
                  number: kind === "number",
                  label: `${property.name} ${opLabel(op, type)}`,
                  placeholder: kind === "number" ? "A number" : "Text",
                };
              const [day] = values;
              return {
                kind: "choices" as const,
                choices:
                  kind === "options"
                    ? optionsOf(property).map(({ name, color }) => ({
                        ...choice(name, name),
                        color,
                      }))
                    : kind === "people"
                      ? [
                          choice(ME, "Me"),
                          ...[...names]
                            .filter(([id]) => id !== me)
                            .map(([id, name]) => choice(id, name)),
                        ]
                      : kind === "date"
                        ? RELATIVE_DATES.map(({ value, label }) => choice(value, label))
                        : [choice(true, "Checked"), choice(false, "Not checked")],
                day:
                  kind === "date"
                    ? { selected: typeof day === "string" ? day.slice(0, 10) : null, today }
                    : null,
              };
            };
            return {
              kind: "condition",
              key,
              // One a phone does not offer, as "starts with", stays among the choices.
              operators: [...new Set([...offeredOps(type), op])].map((each) => ({
                id: each,
                label: opLabel(each, type),
                selected: each === op,
              })),
              value: valueOf(),
              canRemove: written,
            };
          }
          case "all":
        }
        const canAddFilter = takesEntry(filter, properties[0]?.id ?? "");
        // Besides the title, which always shows.
        const count = visibleColumns(definition, view).length - 1;
        const by = named(view.config.groupBy?.propertyId);
        return {
          kind: "all",
          filters: entries.map((entry, index) => ({
            index,
            label: entryText(entry, properties, names),
            editable: entry.type === "condition" && named(entry.propertyId) !== undefined,
          })),
          canAddFilter,
          filterNote: canAddFilter ? null : "This filter can only be added to on the desktop.",
          sorts: sorts.map((sort) => ({
            property: sort.propertyId,
            name: named(sort.propertyId)?.name ?? "",
            direction: sort.direction,
            label: sortText(sort, properties),
          })),
          properties:
            isListed(view) || view.type === "calendar"
              ? `Properties, ${count === 0 ? "none" : count} shown`
              : null,
          grouping: isListed(view) ? (by ? `Grouped by ${by.name}` : "Group") : null,
        };
      };

      const act = (action: ViewOptionsAction, open: OpenSheet) => {
        const { definition, view } = open;
        const { filter, sorts, groupBy } = view.config;
        const named = (id: string | undefined) => definition.properties.find((p) => p.id === id);
        switch (action.type) {
          case "goBack":
            if (place.kind !== first.kind) go(first);
            return;
          case "addFilter":
            go({ kind: "pickFilter" });
            return;
          case "addSort":
            go({ kind: "pickSort" });
            return;
          case "openColumns":
            go({ kind: "columns" });
            return;
          case "openGrouping":
            go({ kind: "grouping" });
            return;
          case "pickProperty": {
            const property = named(action.property);
            if (!property) return;
            if (place.kind === "pickFilter") openCondition(open, property, -1);
            else if (place.kind === "pickSort") {
              sortBy(open, property.id, "asc");
              go(first);
            }
            return;
          }
          case "openFilter": {
            const entry = filterEntries(filter)[action.index];
            const property = entry?.type === "condition" ? named(entry.propertyId) : undefined;
            if (property) openCondition(open, property, action.index);
            return;
          }
          case "removeFilter":
            change({ filter: withEntry(filter, action.index, null) });
            return;
          case "filterProperty": {
            const property = named(head);
            if (property)
              openCondition(
                open,
                property,
                filterEntries(filter).findIndex(
                  (entry) => entry.type === "condition" && entry.propertyId === head,
                ),
              );
            return;
          }
          case "turnSort": {
            const sort = sorts.find((each) => each.propertyId === action.property);
            if (sort) sortBy(open, action.property, sort.direction === "asc" ? "desc" : "asc");
            return;
          }
          case "removeSort":
            unsort(open, action.property);
            return;
          case "sortProperty": {
            if (head === undefined) return;
            const sort = sorts.find((each) => each.propertyId === head);
            if (sort?.direction === action.direction) unsort(open, head);
            else sortBy(open, head, action.direction);
            return;
          }
          case "pickOperator":
            setCondition({ op: action.operator as FilterOp });
            return;
          case "pickValue": {
            if (place.kind !== "condition") return;
            const value = JSON.parse(action.value) as FilterScalar;
            const kind = filterKind(named(place.propertyId)?.type ?? "text");
            const many = kind === "options" || kind === "people";
            setCondition({ values: many ? toggledValue(place.values, value) : [value] });
            return;
          }
          case "pickDay":
            setCondition({ values: [action.day] });
            return;
          case "typeValue": {
            if (place.kind !== "condition") return;
            const isNumber = filterKind(named(place.propertyId)?.type ?? "text") === "number";
            const value = isNumber ? parseNumberInput(action.text) : action.text.trim();
            setCondition({ values: value === null || value === "" ? [] : [value] });
            return;
          }
          case "removeCondition":
            if (place.kind !== "condition") return;
            if (place.written) change({ filter: withEntry(filter, place.index, null) });
            go(first);
            return;
          case "showColumn":
            change({
              columns: withColumn(allColumns(definition, view), action.property, {
                visible: action.shown,
              }),
            });
            return;
          case "stepColumn": {
            const columns = allColumns(definition, view);
            const at = columns.findIndex(({ property }) => property.id === action.property);
            const over = columns[at - 1]?.property;
            if (at === -1 || (action.by === "up" && (!over || over.type === "title"))) return;
            const before = action.by === "up" ? over : columns[at + 2]?.property;
            change({ columns: movedColumns(columns, action.property, before?.id ?? null) });
            return;
          }
          case "groupBy": {
            const propertyId = action.property ?? null;
            if (propertyId === (groupBy?.propertyId ?? null)) return;
            change({ groupBy: propertyId === null ? null : { propertyId, direction: "asc" } });
            return;
          }
          // Other groups: an order of the old ones would hide them all.
          case "pickBucket":
            if (groupBy)
              change({ groupBy: { ...withOrder(groupBy, null), dateBucket: action.bucket } });
            return;
          case "pickDirection":
            if (groupBy)
              change({ groupBy: { ...withOrder(groupBy, null), direction: action.direction } });
            return;
          case "toggleEmpty":
            if (groupBy) change({ groupBy: { ...groupBy, hideEmpty: !groupBy.hideEmpty } });
            return;
          case "showGroup": {
            const key = JSON.parse(action.group) as GroupKey;
            setGroups((shown) =>
              !action.shown && shown.length === 1 ? null : showGroup(shown, key, action.shown),
            );
            return;
          }
          case "stepGroup": {
            const key = JSON.parse(action.group) as GroupKey;
            const isUp = action.by === "up";
            setGroups((shown) => {
              const beside = shown[shown.indexOf(key) + (isUp ? -1 : 1)];
              return beside === undefined || !shown.includes(key)
                ? null
                : moveGroup(shown, key, beside, isUp ? "before" : "after");
            });
            return;
          }
          case "saveView":
            if (saving || !open.edited || !ports.context.getSnapshot().canEdit) return;
            saving = true;
            changed();
            saveForEveryone(ports.writer, open.saved, view)
              .catch(failed(send, "Could not save the view"))
              .finally(() => {
                saving = false;
                changed();
              });
            return;
          case "resetView":
            change(null);
        }
      };

      return {
        state() {
          const open = source.now();
          if (typeof open === "string")
            return { phase: open, title: TITLES.all, canGoBack: false, page: null, edited: null };
          const id =
            place.kind === "condition" ? place.propertyId : place.kind === "property" ? head : null;
          const named = open.definition.properties.find((p) => p.id === id)?.name;
          const title =
            place.kind === "condition" || place.kind === "property"
              ? (named ?? TITLES.all)
              : TITLES[place.kind];
          return {
            phase: "ready",
            title,
            canGoBack: place.kind !== first.kind,
            page: pageOf(open),
            edited: open.edited ? { canSave: ports.context.getSnapshot().canEdit, saving } : null,
          };
        },
        dispatch(action) {
          const open = now();
          if (open) act(action, open);
        },
        connect() {
          const offs = [
            source.follow(() => {
              ask();
              changed();
            }),
            every.subscribe(changed),
          ];
          ask();
          return () => {
            for (const off of offs) off();
          };
        },
      };
    },
  );
}
