import { groupLabel, optionFor } from "../../collection/index.ts";
import type { ViewParams } from "../../collection/index.ts";
import type { DatabaseProperty, GroupKey, ViewRow } from "../../database/index.ts";
import { lineOf, pageOf, perRow, sectionId, statusOf, toast } from "./body.ts";
import type { Body, BodyPorts, Shown } from "./body.ts";
import type { CollectionCard } from "./contract.ts";
import { cardCover, coverSource } from "./cover.ts";
import type { CardCover } from "./cover.ts";
import { dropMove, withMoved } from "./drag.ts";
import type { Moved } from "./drag.ts";
import { createViewReader } from "./list.ts";
import type { ViewReader } from "./list.ts";
import { listParams, listProperties, takesPages } from "./query.ts";
import { moveRow } from "./writes.ts";

// Cards are drawn all at once, since the page scrolls as one: so many, then as many more.
const PAGE = 25;
// The most one query returns.
const MOST = 1000;
// Each column reads again after a write, in no set order.
const SETTLE_MS = 1000;

type Column = { key: GroupKey; reader: ViewReader; limit: number; off: () => void };

type Drawn = {
  shown: Shown;
  params: ViewParams;
  grouping: DatabaseProperty | undefined;
  lineCount: number;
  cover: CardCover | null;
  cardOf: (row: ViewRow) => CollectionCard;
};

export function boardBody(ports: BodyPorts, first: Shown): Body {
  const { views, writer, wait, send, changed, onScreen, keys } = ports;
  const shape = createViewReader(views);
  // By column id: those read so far, which stay, so the page does not get shorter under someone who
  // swipes back.
  const columns = new Map<string, Column>();
  let moved: ReadonlyMap<string, Moved> = new Map();
  const timers = new Set<() => void>();
  // The columns reached so far, and the one after.
  let reached = 1;
  let connected = false;
  let drawn = draw(first);

  function draw(shown: Shown): Drawn {
    const { definition, view, asking, search, names, hasText } = shown;
    const properties = listProperties(definition, view);
    const cover = cardCover(definition, view, !hasText);
    return {
      shown,
      params: listParams(definition, view, asking, search),
      grouping: definition.properties.find((p) => p.id === view.config.groupBy?.propertyId),
      lineCount: properties.length,
      cover,
      cardOf: perRow((row) => ({
        ...pageOf(row),
        // A property has its own line, as on the desktop.
        lines: properties.flatMap((property) => {
          const values = lineOf([property], row, names);
          return values.length > 0 ? [{ id: keys(property.id), values }] : [];
        }),
        image: cover?.property ? coverSource(cover.property, row) : null,
      })),
    };
  }

  const groups = () => shape.getSnapshot().groups;
  const rowsOf = (key: GroupKey): readonly ViewRow[] =>
    withMoved(columns.get(sectionId(key))?.reader.getSnapshot().rows ?? [], key, moved.values());

  // Reads the columns that are reached, and lets go of those that are gone.
  function read() {
    const now = groups();
    const ids = new Set(now.map(({ key }) => sectionId(key)));
    for (const [id, column] of columns) {
      if (ids.has(id)) continue;
      columns.delete(id);
      column.off();
    }
    for (const { key } of now.slice(0, reached + 1)) {
      const id = sectionId(key);
      let column = columns.get(id);
      if (!column) {
        const reader = createViewReader(views);
        column = { key, reader, limit: PAGE, off: () => {} };
        columns.set(id, column);
        ask(column);
        if (connected) column.off = reader.subscribe(changed);
      } else ask(column);
    }
  }
  const ask = ({ key, reader, limit }: Column) =>
    reader.ask({ ...drawn.params, window: { offset: 0, limit, group: key } });

  const canMove = () => drawn.shown.canEdit && takesPages(drawn.grouping);
  const find = (id: string, from: string) => {
    const group = groups().find(({ key }) => sectionId(key) === from);
    const row = group && rowsOf(group.key).find((each) => each.id === id);
    return group && row ? { row, from: group.key } : null;
  };

  function drop(id: string, from: string, to: string, index: number) {
    const card = canMove() ? find(id, from) : null;
    if (!card) return;
    const { definition, view, edited } = drawn.shown;
    const all = groups().map(({ key }) => ({ key, cards: rowsOf(key).map((row) => ({ row })) }));
    const place = { index: all.findIndex(({ key }) => sectionId(key) === to), at: index };
    const change = dropMove(all, card, place, view.config.sorts.length === 0);
    if (!change) return;
    const painted: Moved = {
      ...card,
      to: change.group === undefined ? card.from : change.group,
      beforeId: change.beforeId ?? null,
    };
    const settle = () => {
      // Moved again meanwhile: that has its own.
      if (moved.get(id) !== painted) return;
      moved = new Map([...moved].filter(([each]) => each !== id));
      changed();
    };
    moved = new Map(moved).set(id, painted);
    changed();
    moveRow(writer, definition, { view, edited }, change).then(
      () => {
        const cancel = wait(SETTLE_MS, () => {
          timers.delete(cancel);
          settle();
        });
        timers.add(cancel);
      },
      (error: unknown) => {
        settle();
        send(toast("Could not move the page", error));
      },
    );
  }

  const body: Body = {
    show(shown) {
      if (shown !== drawn.shown) drawn = draw(shown);
      shape.ask({ ...drawn.params, window: { offset: 0, limit: 0 } });
      read();
    },
    state() {
      const { shown, grouping, lineCount, cover, cardOf } = drawn;
      const { layout, sorts } = shown.view.config;
      const now = shape.getSnapshot();
      return {
        kind: "board",
        ...statusOf(shown, now.groups.length > 0, now),
        canMove: canMove(),
        ordered: sorts.length === 0,
        groupName: grouping?.name ?? "",
        lineCount,
        cover: cover && {
          fromText: cover.property === null,
          whole: cover.contain,
          height: cover.height,
        },
        columns: now.groups.map(({ key, count }) => {
          const id = sectionId(key);
          const column = columns.get(id);
          const cards = rowsOf(key);
          const option = grouping && key !== null ? optionFor(grouping, key) : null;
          const limit = column?.limit ?? PAGE;
          const waits = cards.length === 0 && count > 0 && column?.reader.getSnapshot().isLoading;
          return {
            id,
            label: groupLabel(key, grouping),
            color: option?.color ?? null,
            tinted: layout.colorColumns === true && option !== null,
            count,
            phase: !column ? "unread" : waits ? "loading" : "ready",
            cards: cards.map(cardOf),
            more: cards.length >= limit && limit < Math.min(MOST, count) ? count - cards.length : 0,
          };
        }),
      };
    },
    act(action) {
      switch (action.type) {
        case "showColumns":
          if (action.last + 1 <= reached) return;
          reached = action.last + 1;
          read();
          changed();
          return;
        case "showCards":
          onScreen(action.ids);
          return;
        case "showMore": {
          const column = columns.get(action.column);
          if (!column) return;
          column.limit = Math.min(MOST, column.limit + PAGE);
          ask(column);
          changed();
          return;
        }
        case "dropCard":
          drop(action.card, action.from, action.to, action.index);
          return;
        case "moveCard": {
          const card = canMove() && action.to !== action.from && find(action.card, action.from);
          const to = groups().find(({ key }) => sectionId(key) === action.to);
          if (!card || !to) return;
          const { definition, view, edited } = drawn.shown;
          moveRow(writer, definition, { view, edited }, { ...card, group: to.key }).catch(
            (error: unknown) => send(toast("Could not move the page", error)),
          );
          return;
        }
        case "chooseColumn":
          if (!canMove() || !find(action.card, action.from)) return;
          send({ type: "haptic", style: "selection" });
          send({
            type: "chooseColumn",
            view: drawn.shown.view.id,
            card: action.card,
            from: action.from,
          });
          return;
      }
    },
    connect() {
      connected = true;
      const off = shape.subscribe(() => {
        read();
        changed();
      });
      for (const column of columns.values()) column.off = column.reader.subscribe(changed);
      read();
      return () => {
        connected = false;
        off();
        for (const column of columns.values()) column.off();
        for (const cancel of timers) cancel();
        timers.clear();
        moved = new Map();
      };
    },
  };
  body.show(first);
  return body;
}
