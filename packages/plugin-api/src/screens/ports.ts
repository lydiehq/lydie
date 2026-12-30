// What the drivers of `@lydie/contract/screens` ask for, answered by the window's `Backend`: a window may
// have no store of its own (the desktop app's is in another process).
import type { DocumentAccess } from "@lydie/contract";
import { timeout } from "@lydie/contract/screens";
import type { PageQueries, PageQuery, PageReads, Wait, Writer } from "@lydie/contract/screens";

import type { Backend, LiveParams, LiveQueryName, LiveRow } from "../backend.ts";

export type ScreenPorts = {
  workspaceId: string;
  hosted: boolean;
  writer: Writer;
  reads: PageReads;
  newId(): string;
  wait: Wait;
};

type Answer<K extends PageQuery> = {
  [N in LiveQueryName]: LiveRow<N> extends PageQueries[K]["row"]
    ? { name: N; params: (ask: PageQueries[K]["ask"], workspaceId: string) => LiveParams<N> }
    : never;
}[LiveQueryName];

const ANSWERS: { [K in PageQuery]: Answer<K> } = {
  page: { name: "doc.get", params: ({ id, text }) => ({ id, includeBody: text ?? false }) },
  children: {
    name: "doc.firstChildren",
    params: ({ parentId, limit, space }, workspaceId) => ({
      workspaceId,
      parentId,
      limit,
      ...(space ? { space } : {}),
    }),
  },
  pages: { name: "doc.byId", params: ({ ids }) => ({ ids }) },
  recent: { name: "doc.recent", params: ({ limit }, workspaceId) => ({ workspaceId, limit }) },
  paths: { name: "doc.paths", params: ({ ids }) => ({ ids }) },
  favorites: { name: "favorite.list", params: (_, workspaceId) => ({ workspaceId }) },
  collections: { name: "database.list", params: (_, workspaceId) => ({ workspaceId }) },
  definition: { name: "database.get", params: ({ id }) => ({ id }) },
  templates: { name: "database.templates", params: ({ id }) => ({ databaseId: id }) },
  teamspaces: { name: "workspace.teamspaces", params: (_, workspaceId) => ({ workspaceId }) },
  memberships: {
    name: "teamspace.memberships",
    params: ({ of }, workspaceId) => ({ workspaceId, userId: of }),
  },
  access: { name: "doc.access", params: ({ id }) => ({ id }) },
  levels: { name: "doc.accessOf", params: ({ ids }) => ({ ids }) },
  workspace: { name: "workspace.get", params: (_, workspaceId) => ({ workspaceId }) },
  threads: { name: "thread.list", params: ({ page }) => ({ documentId: page }) },
};

// Asked for each page of a list in one go (the trash's), and answered by one query for all of them.
function accessReader(backend: Pick<Backend, "query">) {
  let asked: string[] = [];
  let answer: Promise<Map<string, DocumentAccess>> | null = null;
  return async (id: string): Promise<DocumentAccess[]> => {
    asked.push(id);
    answer ??= Promise.resolve().then(async () => {
      const ids = [...new Set(asked)];
      asked = [];
      answer = null;
      return new Map((await backend.query("doc.accessOf", { ids })).map((a) => [a.documentId, a]));
    });
    const found = (await answer).get(id);
    return found ? [found] : [];
  };
}

// `scope`: the undo stack that what the screen writes goes on.
export function screenPorts(backend: Backend, scope: () => string): ScreenPorts {
  const { workspaceId, mode } = backend.info;
  const accessTo = accessReader(backend);
  const asked = (name: PageQuery, ask: unknown) => ({
    name: ANSWERS[name].name,
    params: ANSWERS[name].params(ask as never, workspaceId),
  });
  return {
    workspaceId,
    hosted: mode === "synced",
    newId: () => backend.newId(),
    wait: timeout,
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
        if (name === "access") return (await accessTo((ask as { id: string }).id)) as never;
        const { name: query, params } = asked(name, ask);
        return (await backend.query(query, params as never)) as never;
      },
    },
  };
}
