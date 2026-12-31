import {
  buttonLabel,
  groupLabel,
  groupsSpanYears,
  visibleColumns,
} from "../../collection/index.ts";
import type { DatabaseProperty, ViewRow } from "../../database/index.ts";
import {
  createTicks,
  lineOf,
  pageOf,
  perRow,
  sectionId,
  statusOf,
  toast,
  valuesOf,
} from "./body.ts";
import type { Body, BodyPorts, Shown } from "./body.ts";
import type { BodyOf, CollectionSection } from "./contract.ts";
import { createCollectionList } from "./list.ts";
import type { CollectionListState, ListItem } from "./list.ts";
import { listParams, listProperties, takesPages } from "./query.ts";
import { cellPress, tableColumns } from "./table.ts";
import { groupWho, leadingCheck, valueParts } from "./values.ts";
import type { Names } from "./values.ts";
import { pressButton } from "./writes.ts";

// The rows in State go in steps of so many, one step past the screen on either side.
const STEP = 25;

export function rowsNear(start: number, end: number, count: number) {
  return {
    first: Math.max(0, Math.floor(start / STEP) * STEP - STEP),
    last: Math.min(count, Math.ceil(Math.max(end, start + 1) / STEP) * STEP + STEP),
  };
}

type Drawn = {
  shown: Shown;
  grouping: DatabaseProperty | undefined;
  rowOf: (row: ViewRow, position: number) => BodyOf<"list">["rows"][number];
  tableRowOf: (row: ViewRow, position: number) => BodyOf<"table">["rows"][number];
  list: Pick<BodyOf<"list">, "check" | "hasValues">;
  table: Pick<BodyOf<"table">, "titleName" | "titleWidth" | "columns">;
};

export function listBody(ports: BodyPorts, kind: "list" | "table", first: Shown): Body {
  const { writer, send, changed, onScreen, keys } = ports;
  const list = createCollectionList(ports.views, ports.wait);
  const ticks = createTicks(ports);
  const running = new Set<string>();
  let screen = { start: 0, end: 0 };
  let asked = "";
  let drawn = draw(first);

  function draw(shown: Shown): Drawn {
    const { definition, view, names, canEdit } = shown;
    const { check, rest } = leadingCheck(listProperties(definition, view));
    const [, ...beside] = visibleColumns(definition, view);
    const lines = perRow((row) => ({ ...pageOf(row), values: lineOf(rest, row, names) }));
    const cells = perRow((row) =>
      beside.map(({ property }) => ({
        id: keys(property.id),
        values:
          property.type === "checkbox" || property.type === "button"
            ? []
            : valuesOf(valueParts(property, row, names)),
      })),
    );
    const now = (property: DatabaseProperty, row: ViewRow) => ({
      checked: property.type === "checkbox" && ticks.isOn(property, row),
      busy: running.has(`${row.id}:${property.id}`),
    });
    // These have more to them than the row says.
    const changing = beside
      .map(({ property }) => property)
      .filter(({ type }) => type === "checkbox" || type === "button");
    return {
      shown,
      grouping: definition.properties.find((p) => p.id === view.config.groupBy?.propertyId),
      rowOf: perRow(
        (row, position) => ({
          ...lines(row),
          position,
          checked: check ? ticks.isOn(check, row) : false,
        }),
        (row, position) => `${position} ${check ? ticks.isOn(check, row) : ""}`,
      ),
      tableRowOf: perRow(
        (row, position) => ({
          ...pageOf(row),
          position,
          cells: cells(row).map((cell, i) => ({ ...cell, ...now(beside[i]!.property, row) })),
        }),
        (row, position) =>
          [position, ...changing.flatMap((property) => Object.values(now(property, row)))].join(),
      ),
      list: {
        check: check ? { id: check.id, name: check.name } : null,
        hasValues: rest.length > 0,
      },
      table: tableColumns(definition, view, canEdit, keys),
    };
  }

  const near = () => rowsNear(screen.start, screen.end, list.getSnapshot().items.length);
  const rowsIn = (items: readonly ListItem[]) => {
    const { rowAt } = list.getSnapshot();
    return items.flatMap((item) => {
      const row = item.kind === "row" ? rowAt(item.position) : undefined;
      return item.kind === "row" && row ? [{ row, position: item.position }] : [];
    });
  };
  const look = () => {
    const seen = list.getSnapshot().items.slice(screen.start, screen.end);
    onScreen(rowsIn(seen).map(({ row }) => row.id));
  };
  const find = (id: string) => list.getSnapshot().find(id);

  // The same ones while the groups are: a view can have a thousand.
  let made: Pick<CollectionListState, "groups" | "closed"> & {
    grouping: DatabaseProperty | undefined;
    names: Names;
    sections: CollectionSection[];
  } = { groups: [], closed: new Set(), grouping: undefined, names: new Map(), sections: [] };
  function sectionsNow() {
    const { groups, closed } = list.getSnapshot();
    const { grouping } = drawn;
    const { names } = drawn.shown;
    const isSame = made.groups === groups && made.closed === closed && made.names === names;
    if (isSame && made.grouping === grouping) return made.sections;
    const colors = new Map(
      grouping?.config.options?.map(({ name, color }) => [name, color] as const).reverse(),
    );
    const spansYears = groupsSpanYears(
      grouping,
      groups.map(({ key }) => key),
    );
    const sections = groups
      .filter((group) => group.count > 0)
      .map(({ key, label, count, start }): CollectionSection => ({
        id: sectionId(key),
        label: groupLabel(key, grouping, label ?? groupWho(key, grouping, names), spansYears),
        color: key === null ? null : (colors.get(key) ?? null),
        count,
        start,
        collapsed: closed.has(key),
      }));
    made = { groups, closed, grouping, names, sections };
    return sections;
  }

  function run(property: DatabaseProperty, row: ViewRow) {
    const key = `${row.id}:${property.id}`;
    if (running.has(key) || !property.config.button?.actions.length) return;
    running.add(key);
    changed();
    pressButton(writer, property.id, row.id)
      .catch((error: unknown) => send(toast(`“${buttonLabel(property)}” did not run`, error)))
      .finally(() => {
        running.delete(key);
        changed();
      });
  }

  const body: Body = {
    show(shown) {
      if (shown !== drawn.shown) drawn = draw(shown);
      const { definition, view, search, asking } = shown;
      // A closed group would hide what the search found.
      const closed = search ? [] : (view.config.groupBy?.collapsed ?? []);
      const params = listParams(definition, view, asking, search);
      const question = JSON.stringify([params, closed]);
      if (question === asked) return;
      asked = question;
      list.ask(params, closed);
    },
    state() {
      const { shown } = drawn;
      const { items, ...read } = list.getSnapshot();
      const { groupBy } = shown.view.config;
      const { first: from, last } = near();
      const rows = rowsIn(items.slice(from, last));
      const sections = sectionsNow();
      const status = statusOf(shown, items.length > 0, read);
      const shared = {
        ...status,
        grouped: groupBy !== null,
        total:
          sections.length > 0
            ? sections.reduce((sum, section) => sum + section.count, 0)
            : items.length,
        sections,
        canAddToSection: shown.canEdit && takesPages(drawn.grouping),
        canAdd: shown.canEdit && !groupBy && status.phase !== "loading",
      };
      return kind === "list"
        ? {
            kind,
            ...shared,
            ...drawn.list,
            rows: rows.map(({ row, position }) => drawn.rowOf(row, position)),
          }
        : {
            kind,
            ...shared,
            ...drawn.table,
            rows: rows.map(({ row, position }) => drawn.tableRowOf(row, position)),
          };
    },
    act(action) {
      switch (action.type) {
        case "showItems": {
          const before = near();
          screen = { start: action.start, end: action.end };
          list.show(action.start, action.end);
          const after = near();
          if (before.first !== after.first || before.last !== after.last) changed();
          look();
          return;
        }
        case "toggleSection": {
          const group = list
            .getSnapshot()
            .groups.find(({ key }) => sectionId(key) === action.section);
          if (group) list.toggle(group.key);
          return;
        }
        case "pressCell": {
          const { definition, canEdit } = drawn.shown;
          const row = find(action.page);
          const property = definition.properties.find((p) => p.id === action.property);
          // The box in front of a list's rows, or a column.
          const drawnAs =
            kind === "list"
              ? drawn.list.check?.id === action.property
              : drawn.table.columns.some((column) => column.id === action.property);
          if (!row || !property || !drawnAs) return;
          const press = cellPress(property, !canEdit);
          if (press === "toggle") ticks.press(property, row);
          else if (press === "run") run(property, row);
          else if (press === "edit")
            send({ type: "editValue", page: row.id, property: property.id });
          else send({ type: "openPage", page: row.id, isNew: false });
          return;
        }
      }
    },
    connect: () =>
      list.subscribe(() => {
        changed();
        look();
      }),
  };
  body.show(first);
  return body;
}
