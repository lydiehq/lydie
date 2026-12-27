// What the screens over the page tree read. The questions are named here and answered by the store of
// each platform, so no screen holds SQL.
import type {
  DocumentAccess,
  TeamspaceMemberRow,
  TeamspaceRow,
  WorkspaceRow,
} from "../../access.ts";
import type { TemplateRef } from "../../collection/index.ts";
import type { Database, DatabaseDefinition } from "../../database/index.ts";
import type { ChildEntry, Document, Properties } from "../../entities.ts";
import type { Favorite } from "../../favorite.ts";
import type { ThreadRow } from "../../thread.ts";
import type { LiveRows } from "../screen.ts";

// Of a level of the tree, the pages of one section: a teamspace's, the person's own, or those that
// others share with them.
export type PageSpace = { teamspaceId: string } | { privateOf: string } | { sharedWith: string };

// A page on the way up from page `of`: itself, its parent, and so on.
export type PathEntry = {
  of: string;
  id: string;
  title: string;
  properties: Properties;
  deletedAt: string | null;
  collection: boolean;
  teamspaceId: string | null;
  privateOwnerId: string | null;
};

type NoAsk = Record<string, never>;

export type PageQueries = {
  // `text`: with its Markdown, where that is on this device.
  page: {
    ask: { id: string; text?: boolean };
    row: { document: Document; body?: { markdown: string } | null };
  };
  children: { ask: { parentId: string | null; limit: number; space?: PageSpace }; row: ChildEntry };
  pages: { ask: { ids: readonly string[] }; row: Document };
  // Changed last, first.
  recent: { ask: { limit: number }; row: Document };
  paths: { ask: { ids: readonly string[] }; row: PathEntry };
  favorites: { ask: NoAsk; row: Favorite };
  collections: { ask: NoAsk; row: Database };
  definition: { ask: { id: string }; row: DatabaseDefinition };
  templates: { ask: { id: string }; row: TemplateRef };
  teamspaces: { ask: NoAsk; row: TeamspaceRow };
  memberships: { ask: { of: string }; row: TeamspaceMemberRow };
  access: { ask: { id: string }; row: DocumentAccess };
  workspace: { ask: NoAsk; row: WorkspaceRow };
  threads: { ask: { page: string }; row: ThreadRow };
};
export type PageQuery = keyof PageQueries;

export type OpenQuery<T> = {
  readonly state: LiveRows<T>;
  subscribe(listener: () => void): () => void;
  close(): unknown;
};

export type PageReads = {
  live<K extends PageQuery>(name: K, ask: PageQueries[K]["ask"]): OpenQuery<PageQueries[K]["row"]>;
  once<K extends PageQuery>(
    name: K,
    ask: PageQueries[K]["ask"],
  ): Promise<readonly PageQueries[K]["row"][]>;
};

const UNREAD: LiveRows<never> = { data: [], isLoading: true, error: undefined };

// A screen's questions, each asked once and followed while the screen is.
export function createAsker(reads: PageReads, changed: () => void) {
  const open = new Map<string, { live: OpenQuery<unknown>; off: () => void }>();
  let follows = false;
  // What was known as the screen was left. What it had begun can still ask, and opens nothing by it.
  let left: Map<string, LiveRows<unknown>> | null = null;
  return {
    ask<K extends PageQuery>(name: K, ask: PageQueries[K]["ask"]): LiveRows<PageQueries[K]["row"]> {
      const key = `${name}${JSON.stringify(ask)}`;
      if (left) return (left.get(key) ?? UNREAD) as LiveRows<PageQueries[K]["row"]>;
      let found = open.get(key);
      if (!found) {
        const live = reads.live(name, ask);
        open.set(key, (found = { live, off: follows ? live.subscribe(changed) : () => {} }));
      }
      return found.live.state as LiveRows<PageQueries[K]["row"]>;
    },
    follow() {
      follows = true;
      left = null;
      for (const each of open.values()) each.off = each.live.subscribe(changed);
    },
    leave() {
      follows = false;
      left = new Map([...open].map(([key, { live }]) => [key, live.state]));
      for (const { live, off } of open.values()) {
        off();
        void live.close();
      }
      open.clear();
    },
  };
}
