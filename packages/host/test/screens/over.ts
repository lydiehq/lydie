// The screens' shared functions over an open workspace, for the tests of what they do to a store.
import type { DatabaseProperty, PropertyValue, TrashItem } from "@lydie/contract";
import * as screens from "@lydie/contract/screens";
import type { Beside, FindPorts, Found, FoundPage, MoveTarget } from "@lydie/contract/screens";
import { uuid } from "@lydie/runtime";
import { pageReads } from "@lydie/store";

import { searchPorts, sendToSection } from "../../src/index.ts";
import type { Api, Core, PageTree } from "../../src/index.ts";

type Runtime = Pick<Core, "runtime">;
type Reading = Pick<Core, "store" | "hosted"> & Partial<Pick<Core, "workspaceId">>;
type FindCore = Pick<Core, "store" | "workspaceId" | "hosted"> & {
  tree: Pick<PageTree, "sectionOf" | "opened">;
};

export const setValue = (
  { runtime }: Runtime,
  property: Pick<DatabaseProperty, "id" | "databaseId">,
  rowId: string,
  value: PropertyValue,
) => screens.setValue(runtime, property, rowId, value);

export const pressButton = ({ runtime }: Runtime, propertyId: string, rowId: string) =>
  screens.pressButton(runtime, propertyId, rowId);

const findPorts = (core: FindCore): FindPorts => ({
  ...searchPorts(core),
  reads: pageReads(core.store, core.workspaceId),
  tree: core.tree,
  wait: screens.timeout,
});

// `onPages` is called again when the server adds to what is found here.
export async function findPages(
  core: FindCore,
  text: string,
  onPages: (pages: readonly FoundPage[]) => void,
): Promise<void> {
  let count = -1;
  await screens.findPages(
    { ...findPorts(core), searchHere: null },
    text,
    new AbortController().signal,
    ({ pages }) => {
      if (pages.length !== count) onPages(pages);
      count = pages.length;
    },
    0,
  );
}

export const searchHosted = (
  core: FindCore,
  text: string,
  signal: AbortSignal,
  onFound: (found: Found) => void,
  delayMs?: number,
) => screens.findPages(findPorts(core), text, signal, onFound, delayMs);

export const pagesToJumpTo = (core: FindCore, limit?: number) =>
  screens.pagesToJumpTo(findPorts(core), limit);

const over = ({ store, runtime, workspaceId, hosted, tree }: Core) => ({
  reads: pageReads(store, workspaceId),
  writer: runtime,
  workspaceId,
  hosted: hosted !== null,
  newId: uuid,
  keptView: (id: string) => screens.rememberedView(store, id),
  tree,
});

export const newPageInSection = (core: Core, teamspaceId: string | null) =>
  screens.newPageInSection(over(core), teamspaceId);
export const newPageInside = (core: Core, id: string) => screens.newPageInside(over(core), id);

export const setFavorite = ({ runtime }: Runtime, id: string, on: boolean) =>
  screens.setFavorite({ writer: runtime }, id, on);
export const trashPage = ({ runtime }: Runtime, id: string) =>
  screens.trashPage({ writer: runtime }, id);
export const restorePage = ({ runtime }: Runtime, id: string) =>
  screens.restorePage({ writer: runtime }, id);
export const duplicateRow = ({ store, runtime }: Pick<Core, "store" | "runtime">, id: string) =>
  screens.duplicateRow({ reads: pageReads(store, ""), writer: runtime }, id);

const reading = ({ store, hosted, workspaceId = "" }: Reading) => ({
  reads: pageReads(store, workspaceId),
  hosted: hosted !== null,
});

export const movePage = (
  core: Reading & Runtime,
  id: string,
  parentId: string | null,
  beside?: Beside,
) => screens.movePage({ ...reading(core), writer: core.runtime }, id, parentId, beside);

export const moveToSection = (
  core: Pick<Core, "store" | "workspaceId" | "tree">,
  api: Api,
  id: string,
  teamspaceId: string | null,
  beside?: Beside,
) =>
  screens.moveToSection(
    {
      reads: pageReads(core.store, core.workspaceId),
      tree: core.tree,
      sendToSection: sendToSection(core, api),
    },
    id,
    teamspaceId,
    beside,
  );

export const moveQuestion = (core: Reading, me: string, id: string, to: MoveTarget) =>
  screens.moveQuestion(screens.moveReads(reading(core).reads), me, id, to);

export const listTrash = ({ store, runtime, workspaceId, hosted }: Core) =>
  screens.listTrash({
    writer: runtime,
    reads: pageReads(store, workspaceId),
    workspaceId,
    hosted: hosted !== null,
  });

type Entry = Pick<TrashItem, "kind" | "id">;
export const restoreItem = ({ runtime }: Runtime, entry: Entry) =>
  screens.restoreItem({ writer: runtime }, entry);
export const deleteForever = ({ runtime }: Runtime, entry: Entry) =>
  screens.deleteForever({ writer: runtime }, entry);
export const emptyTrash = ({ runtime, workspaceId }: Pick<Core, "runtime" | "workspaceId">) =>
  screens.emptyTrash({ writer: runtime, workspaceId });
export const asksBeforeTrash = (
  { store, workspaceId }: Pick<Core, "store" | "workspaceId">,
  id: string,
) => screens.asksBeforeTrash({ reads: pageReads(store, workspaceId) }, id);
