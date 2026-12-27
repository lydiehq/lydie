// What the editor's screens and the app's shortcuts do with pages, as the screens' drivers do it
// (@lydie/contract/screens).
import * as screens from "@lydie/contract/screens";
import type { Beside, MadePage, PagePorts } from "@lydie/contract/screens";
import { uuid } from "@lydie/runtime";

import type { Core } from "./core-host";
import { sendToSection } from "./page-ports";
import type { Api } from "./page-ports";
import { pageReads } from "./page-reads";

export { isFavorite, pageActions, pageLink } from "@lydie/contract/screens";
export type { PageAction, PageActionId, PageSituation } from "@lydie/contract/screens";

type Open = Pick<Core, "store" | "runtime" | "workspaceId" | "hosted">;

const over = ({ store, runtime, workspaceId, hosted }: Open) => ({
  reads: pageReads(store, workspaceId),
  writer: runtime,
  workspaceId,
  hosted: hosted !== null,
  newId: uuid,
  keptView: (id: string) => screens.rememberedView(store, id),
});

export const setFavorite = ({ runtime }: Pick<Core, "runtime">, id: string, on: boolean) =>
  screens.setFavorite({ writer: runtime }, id, on);

export const newPageInSection = (core: Core, teamspaceId: string | null, title?: string) =>
  screens.newPageInSection({ ...over(core), tree: core.tree }, teamspaceId, title);

export const newPageInside = (core: Core, id: string): Promise<MadePage> =>
  screens.newPageInside({ ...over(core), tree: core.tree }, id);

type Reading = Pick<Core, "store" | "hosted"> & Partial<Pick<Core, "workspaceId">>;
const reading = ({ store, hosted, workspaceId = "" }: Reading) => ({
  reads: pageReads(store, workspaceId),
  hosted: hosted !== null,
});

export const movePage = (
  core: Reading & Pick<Core, "runtime">,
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

export const moveQuestion = (
  core: Pick<Core, "store" | "hosted" | "workspaceId">,
  ...rest: Rest<typeof screens.moveQuestion>
) => screens.moveQuestion(reading(core), ...rest);
type Rest<F extends (ports: Pick<PagePorts, "reads" | "hosted">, ...rest: never[]) => unknown> =
  Parameters<F> extends [unknown, ...infer R] ? R : never;

export const trashPage = ({ runtime }: Pick<Core, "runtime">, id: string) =>
  screens.trashPage({ writer: runtime }, id);

export const restorePage = ({ runtime }: Pick<Core, "runtime">, id: string) =>
  screens.restorePage({ writer: runtime }, id);

export const duplicateRow = (
  { store, runtime }: Pick<Core, "store" | "runtime">,
  id: string,
): Promise<void> => screens.duplicateRow({ reads: pageReads(store, ""), writer: runtime }, id);
