// What the screens over the page tree are given (@lydie/contract/screens), over what is open here.
import * as screens from "@lydie/contract/screens";
import type { FindPorts, LiveEntry, PagePorts } from "@lydie/contract/screens";
import { placeKey, uuid } from "@lydie/runtime";
import { cachedPageReads } from "@lydie/store";
import type { ApiClient } from "@lydie/sync";

import type { Core } from "./core-host.ts";

export type Api = Pick<ApiClient, "post">;

type Who = {
  me: string | null;
  // The server's API; null where no account can be signed in to.
  api: Api | null;
};

export function pagePorts(core: Core, who: () => Who): PagePorts {
  const { store, runtime, workspaceId, live, tree, hosted } = core;
  const { api } = who();
  return {
    workspaceId,
    hosted: hosted !== null,
    me: () => who().me,
    reads: cachedPageReads(store, live, workspaceId),
    writer: runtime,
    tree,
    keptView: (id) => screens.rememberedView(store, id),
    sendToSection: hosted && api ? sendToSection(core, api) : null,
    newId: uuid,
    wait: screens.timeout,
    report: (what, error) => console.error(`${what} failed`, error),
  };
}

export function sendToSection(
  { store, workspaceId }: Pick<Core, "store" | "workspaceId">,
  api: Api,
): NonNullable<PagePorts["sendToSection"]> {
  return async (id, teamspaceId, beside) => {
    // Between its new neighbours at once, not last and then there.
    const sortKey =
      beside.beforeId || beside.afterId
        ? await store.ports.db.read((tx) => placeKey(tx, workspaceId, null, beside, id))
        : undefined;
    await api.post(`/v1/documents/${id}/space`, { teamspaceId, ...(sortKey ? { sortKey } : {}) });
  };
}

export const searchPorts = ({
  store,
  workspaceId,
  hosted,
}: Pick<Core, "store" | "workspaceId" | "hosted">): Pick<
  FindPorts,
  "search" | "searchHere" | "searchThere"
> => ({
  search: (text, limit) => store.search(workspaceId, text, { limit }),
  searchHere: hosted ? (text, limit) => hosted.searchHere(text, limit) : null,
  searchThere: hosted ? (text, limit, signal) => hosted.search(text, limit, signal) : null,
});

// A map of names reads as {} in JSON.
const said = (value: unknown) =>
  JSON.stringify(value, (_, each: unknown) => (each instanceof Map ? [...each] : each));

export type Settable<T> = LiveEntry<T> & { set: (next: T) => void };

// A value the hooks of a screen hand to its driver.
export function settable<T>(first: T): Settable<T> {
  const listeners = new Set<() => void>();
  let value = first;
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      if (said(next) === said(value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
}
