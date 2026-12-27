import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import type {
  CollectionViewsAction,
  CollectionViewsEffect,
  CollectionViewsState,
} from "./contract.ts";
import { sheetSource } from "./open.ts";
import type { SheetPorts } from "./open.ts";

export type CollectionViewsScreen = Screen<
  CollectionViewsState,
  CollectionViewsAction,
  CollectionViewsEffect
>;

export function collectionViewsScreen(id: string, ports: SheetPorts): CollectionViewsScreen {
  return createScreen<CollectionViewsState, CollectionViewsAction, CollectionViewsEffect>(
    ({ send, changed }) => {
      const source = sheetSource(ports, id);
      return {
        state() {
          const open = source.now();
          if (typeof open === "string") return { phase: open, views: [] };
          return {
            phase: "ready",
            views: open.definition.views.map((view) => ({
              id: view.id,
              name: view.name,
              type: view.type,
              selected: view.id === open.saved.id,
            })),
          };
        },
        dispatch({ view }) {
          ports.choices.choose(id, view);
          send({ type: "close" });
        },
        connect: () => source.follow(changed),
      };
    },
  );
}
