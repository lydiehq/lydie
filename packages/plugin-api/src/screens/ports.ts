// What the drivers of `@lydie/contract/screens` ask for, answered by the window's `Backend`: a window may
// have no store of its own (the desktop app's is in another process).
import type { PageQueries, PageQuery, PageReads, Writer } from "@lydie/contract/screens";

import type { Backend, LiveParams, LiveQueryName, LiveRow } from "../backend.ts";

export type ScreenPorts = {
  workspaceId: string;
  hosted: boolean;
  writer: Writer;
  reads: PageReads;
};

type Answer<K extends PageQuery> = {
  [N in LiveQueryName]: LiveRow<N> extends PageQueries[K]["row"]
    ? { name: N; params: (ask: PageQueries[K]["ask"], workspaceId: string) => LiveParams<N> }
    : never;
}[LiveQueryName];

// The backend has no query yet for the others: `children` of what is shared, `pages`, `paths`, `recent`
// and `collections` as screens ask for them.
const ANSWERS: { [K in PageQuery]?: Answer<K> } = {
  page: { name: "doc.get", params: ({ id, text }) => ({ id, includeBody: text ?? false }) },
  favorites: { name: "favorite.list", params: (_, workspaceId) => ({ workspaceId }) },
  definition: { name: "database.get", params: ({ id }) => ({ id }) },
  teamspaces: { name: "workspace.teamspaces", params: (_, workspaceId) => ({ workspaceId }) },
  memberships: {
    name: "teamspace.memberships",
    params: ({ of }, workspaceId) => ({ workspaceId, userId: of }),
  },
  access: { name: "doc.access", params: ({ id }) => ({ id }) },
  workspace: { name: "workspace.get", params: (_, workspaceId) => ({ workspaceId }) },
  threads: { name: "thread.list", params: ({ page }) => ({ documentId: page }) },
};

// `scope`: the undo stack that what the screen writes goes on.
export function screenPorts(backend: Backend, scope: () => string): ScreenPorts {
  const { workspaceId, mode } = backend.info;
  const asked = (name: PageQuery, ask: unknown) => {
    const answer = ANSWERS[name];
    if (!answer) throw new Error(`The backend does not answer "${name}" for screens yet`);
    return { name: answer.name, params: answer.params(ask as never, workspaceId) };
  };
  return {
    workspaceId,
    hosted: mode === "synced",
    writer: {
      execute: (id, input, options) => backend.execute(id, input, { scope: scope(), ...options }),
      transaction: (label, run) => backend.transaction(label, run, { scope: scope() }),
    },
    reads: {
      live(name, ask) {
        const { name: query, params } = asked(name, ask);
        const handle = backend.live(query, params as never);
        return {
          get state() {
            return handle.getSnapshot() as never;
          },
          subscribe: handle.subscribe,
          // It runs only while it has subscribers.
          close() {},
        };
      },
      async once(name, ask) {
        const { name: query, params } = asked(name, ask);
        return (await backend.query(query, params as never)) as never;
      },
    },
  };
}
