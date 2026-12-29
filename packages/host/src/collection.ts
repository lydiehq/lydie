// A collection on the phone: the screens' shared core (@lydie/contract/screens) over what is open here.
import type { DatabaseDefinition } from "@lydie/contract";
import * as screens from "@lydie/contract/screens";
import type {
  CollectionScreen,
  LiveEntry,
  MenuPorts,
  NewRow,
  Writer,
} from "@lydie/contract/screens";
import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";

import { viewChoices } from "./collection-view.ts";
import type { Core } from "./core-host.ts";

export {
  createCollectionList,
  createViewReader,
  listParams,
  listProperties,
  openView,
  placingDate,
  takesPages,
} from "@lydie/contract/screens";
export type {
  Asking,
  CardMove,
  CollectionList,
  CollectionListState,
  CreatedRow,
  ListItem,
  NewRow,
  ViewReader,
} from "@lydie/contract/screens";

type Rest<F extends (writer: Writer, ...rest: never[]) => unknown> =
  Parameters<F> extends [unknown, ...infer R] ? R : never;

export const setValues = (
  { runtime }: Pick<Core, "runtime">,
  ...rest: Rest<typeof screens.setValues>
) => screens.setValues(runtime, ...rest);

export const moveRow = (
  { runtime }: Pick<Core, "runtime">,
  ...rest: Rest<typeof screens.moveRow>
) => screens.moveRow(runtime, ...rest);

export const createRow = (
  { store, runtime, hosted }: Pick<Core, "store" | "runtime" | "hosted">,
  definition: DatabaseDefinition,
  row?: NewRow,
) =>
  screens.createRow(
    {
      writer: runtime,
      newId: uuid,
      templates: () => store.query(queries.databaseTemplates(definition.database.id)),
      templatesHaveNoText: hosted !== null,
    },
    definition,
    row,
  );

type Context = screens.CollectionContext;

const sameContext = ({ names, ...a }: Context, { names: others, ...b }: Context) =>
  JSON.stringify([a, [...names]]) === JSON.stringify([b, [...others]]);

// Who looks at a collection and what they may do, as the screen's hooks have it.
export function createCollectionContext(first: Context): LiveEntry<Context> & {
  set: (next: Context) => void;
} {
  const listeners = new Set<() => void>();
  let context = first;
  return {
    getSnapshot: () => context,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      if (sameContext(context, next)) return;
      context = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export function openCollection(
  { store, runtime, live, hosted }: Pick<Core, "store" | "runtime" | "live" | "hosted">,
  id: string,
  context: LiveEntry<Context>,
  menus?: MenuPorts,
): CollectionScreen {
  return screens.collectionScreen(id, {
    definition: live.definition,
    templates: (databaseId) => live.get(queries.databaseTemplates(databaseId)),
    views: live,
    context,
    choices: viewChoices(store),
    writer: runtime,
    prefetch: (ids) => hosted?.prefetch(ids),
    newId: uuid,
    wait: screens.timeout,
    ...(menus ? { menus } : {}),
  });
}
