import { groupLabel, groupsSpanYears, optionFor } from "../../collection/index.ts";
import type { DatabaseProperty, GroupKey, ViewGroup } from "../../database/index.ts";
import { failure, sectionId } from "../collection/body.ts";
import { createViewReader } from "../collection/list.ts";
import { listParams } from "../collection/query.ts";
import { moveRow } from "../collection/writes.ts";
import { failed } from "../pages/questions.ts";
import type { PageReads } from "../pages/reads.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import { createUndo } from "../toast.ts";
import type { MoveCardAction, MoveCardEffect, MoveCardState } from "./contract.ts";
import { isOpenSheet, sheetSource } from "./open.ts";
import type { SheetPorts } from "./open.ts";

// `from`: the id of the column the card is in.
export type MoveCardOpen = { collection: string; view: string; card: string; from: string };
export type MoveCardPorts = SheetPorts & { reads: Pick<PageReads, "once"> };
export type MoveCardScreen = Screen<MoveCardState, MoveCardAction, MoveCardEffect>;

const labelIn = (
  groups: readonly ViewGroup[],
  { key, label }: ViewGroup,
  by: DatabaseProperty | undefined,
) => {
  const keys = groups.map((group) => group.key);
  return groupLabel(key, by, label, groupsSpanYears(by, keys));
};

const NO_ROWS = { offset: 0, limit: 0 };

export function moveCardScreen(
  { collection, view: viewId, card, from }: MoveCardOpen,
  ports: MoveCardPorts,
): MoveCardScreen {
  return createScreen<MoveCardState, MoveCardAction, MoveCardEffect>(({ send, changed }) => {
    const source = sheetSource(ports, collection, viewId);
    const reader = createViewReader(ports.views);
    const undo = createUndo(ports.writer, send);
    let moving = false;
    const ask = () => {
      const open = source.now();
      if (!isOpenSheet(open)) return;
      const { definition, view } = open;
      reader.ask({ ...listParams(definition, view, ports.context.getSnapshot()), window: NO_ROWS });
    };

    const pick = (group: string) => {
      const open = source.now();
      const { groups } = reader.getSnapshot();
      const column = groups.find(({ key }) => sectionId(key) === group);
      if (moving || !isOpenSheet(open) || !column) return;
      if (group === from) {
        send({ type: "close" });
        return;
      }
      moving = true;
      const move = async () => {
        const [page] = await ports.reads.once("page", { id: card });
        if (!page || page.document.deletedAt) throw new Error("It is no longer here.");
        const { definition, view } = open;
        const by = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
        const step = undo.step();
        await moveRow(
          ports.writer,
          definition,
          open,
          { row: page.document, group: column.key, from: JSON.parse(from) as GroupKey },
          { step },
        );
        // Another column is seldom on the same screen.
        undo.offer(`Moved to ${labelIn(groups, column, by)}`, step, `moved ${card}`);
      };
      move()
        .then(() => send({ type: "close" }), failed(send, "Could not move the page"))
        .finally(() => {
          moving = false;
        });
    };

    return {
      state() {
        const open = source.now();
        if (!isOpenSheet(open)) return { ...open, groups: [] };
        const { definition, view } = open;
        const { groups, isLoading, error } = reader.getSnapshot();
        const by = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
        return {
          phase: groups.length > 0 ? "ready" : isLoading ? "loading" : error ? "failed" : "ready",
          message: groups.length === 0 && error ? failure(error) : null,
          groups: groups.map((column) => ({
            id: sectionId(column.key),
            label: labelIn(groups, column, by),
            color: (by && column.key !== null && optionFor(by, column.key)?.color) || null,
            selected: sectionId(column.key) === from,
          })),
        };
      },
      dispatch(action) {
        if (action.type === "undoStep") undo.take(action.step);
        else pick(action.group);
      },
      connect() {
        const offs = [
          source.follow(() => {
            ask();
            changed();
          }),
          reader.subscribe(changed),
        ];
        ask();
        return () => {
          for (const off of offs) off();
        };
      },
    };
  });
}
