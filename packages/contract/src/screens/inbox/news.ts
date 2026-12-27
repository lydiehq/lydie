// What is for the person who is signed in: what others said to them in comments, and the rows they were
// put on. Made from what sync brings. Which of it was read is kept on this phone, since the server keeps
// no such thing.
import type { ActorRef } from "../../entities.ts";
import type { Layouts } from "../collection/choices.ts";
import type { OpenQuery } from "../pages/reads.ts";

export type SaidToMe = {
  id: string;
  // The thread itself, also when the row is one of its replies.
  threadId: string;
  isReply: boolean;
  documentId: string;
  title: string;
  body: string;
  createdAt: string;
  createdBy: ActorRef | null;
};
export type AssignedToMe = {
  documentId: string;
  propertyId: string;
  // "Assignee", "Owner": what the person is on the row.
  property: string;
  title: string;
  updatedAt: string;
  updatedBy: ActorRef | null;
};

const LAYOUT = "mobile-inbox";

export type InboxItem = {
  id: string;
  documentId: string;
  title: string;
  by: ActorRef | null;
  at: string;
  isRead: boolean;
} & (
  | { kind: "comment" | "reply"; threadId: string; text: string }
  // `property`: what they are on the row, as "Assignee".
  | { kind: "assigned"; property: string }
);

export type InboxNews = {
  // Newest first.
  items: readonly InboxItem[];
  unread: number;
  isLoading: boolean;
  error: Error | undefined;
};

type Observable<T> = { get(): T; subscribe(listener: (value: T) => void): () => void };

export type Inbox = Observable<InboxNews> & {
  markRead(id: string): void;
  markAllRead(): void;
  close(): Promise<void>;
};

type Seen = {
  read: string[];
  // Every row they are on, and since when as far as this phone saw it; null when it is no news (they
  // did it themselves, or it was so before this phone looked).
  assigned: Record<string, { at: string; by: ActorRef | null } | null>;
};

const keyOf = (row: AssignedToMe) => `${row.documentId}:${row.propertyId}`;

function readSeen(stored: unknown): Seen | null {
  const { read, assigned } = (stored ?? {}) as Partial<Seen>;
  return Array.isArray(read) && assigned ? { read, assigned } : null;
}

const NOTHING: InboxNews = { items: [], unread: 0, isLoading: true, error: undefined };

export function createInbox(options: {
  // Newest first, and no more than a list has use for.
  said(): OpenQuery<SaidToMe>;
  assigned(): OpenQuery<AssignedToMe>;
  // What was read is kept there.
  layouts: Layouts["layouts"];
  workspaceId: string;
  userId: string;
  // Sync's: until the workspace has been downloaded, everything in it would be news.
  status: Observable<{ awaitingFirstSync: boolean }>;
}): Inbox {
  const { layouts, workspaceId, userId, status } = options;
  const layout = `${LAYOUT}:${workspaceId}`;
  const listeners = new Set<(state: InboxNews) => void>();
  let state = NOTHING;
  let seen: Seen | null = null;
  let stop: (() => Promise<void>) | null = null;
  let saving: Promise<unknown> = Promise.resolve();
  let isClosed = false;

  function save(next: Seen) {
    seen = next;
    saving = saving.then(() => layouts.save(layout, next)).catch(() => {});
  }

  function start() {
    const said = options.said();
    const assigned = options.assigned();
    let isRead = false;
    let isStopped = false;

    // What this phone had not seen of the rows they are on.
    function take(rows: readonly AssignedToMe[], before: Seen): Seen {
      const next: Seen["assigned"] = {};
      let changed = Object.keys(before.assigned).length !== rows.length;
      const added = new Set<string>();
      for (const row of rows) {
        const key = keyOf(row);
        if (key in before.assigned) next[key] = before.assigned[key]!;
        else {
          changed = true;
          added.add(key);
          next[key] = row.updatedBy === userId ? null : { at: row.updatedAt, by: row.updatedBy };
        }
      }
      // Taken off a row and put on it again is news again.
      const read = before.read.filter((id) => !added.has(id));
      return changed ? { read, assigned: next } : before;
    }

    function update() {
      if (!isRead || isStopped || said.state.isLoading || assigned.state.isLoading) return;
      // Nothing came, which is not to be kept as if nobody had said anything.
      const error = said.state.error ?? assigned.state.error;
      if (error) {
        set({ ...state, isLoading: false, error });
        return;
      }
      const { data: messages } = said.state;
      const { data: rows } = assigned.state;
      if (!seen) {
        if (status.get().awaitingFirstSync) return;
        save({
          read: messages.map(({ id }) => id),
          assigned: Object.fromEntries(rows.map((row) => [keyOf(row), null])),
        });
      }
      const now = take(rows, seen!);
      if (now !== seen) save(now);
      const read = new Set(now.read);
      const items: InboxItem[] = [
        ...messages.map((row) => ({
          id: row.id,
          kind: row.isReply ? ("reply" as const) : ("comment" as const),
          documentId: row.documentId,
          threadId: row.threadId,
          title: row.title,
          text: row.body,
          by: row.createdBy,
          at: row.createdAt,
          isRead: read.has(row.id),
        })),
        ...rows.flatMap((row) => {
          const key = keyOf(row);
          const news = now.assigned[key];
          return news
            ? [
                {
                  id: key,
                  kind: "assigned" as const,
                  documentId: row.documentId,
                  title: row.title,
                  property: row.property,
                  ...news,
                  isRead: read.has(key),
                },
              ]
            : [];
        }),
      ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.id < b.id ? -1 : 1));
      set({
        items,
        unread: items.filter((item) => !item.isRead).length,
        isLoading: false,
        error: undefined,
      });
    }

    again = update;
    const offs = [
      said.subscribe(update),
      assigned.subscribe(update),
      // The end of the download may change nothing the queries ask for.
      status.subscribe(() => {
        if (!seen) update();
      }),
    ];
    void saving
      .then(() => layouts.load(layout))
      .catch(() => null)
      .then((stored) => {
        seen ??= readSeen(stored);
        isRead = true;
        update();
      });
    return async () => {
      isStopped = true;
      again = () => {};
      for (const off of offs) off();
      await Promise.all([said.close(), assigned.close()]);
    };
  }
  let again = () => {};

  function set(next: InboxNews) {
    state = next;
    for (const listener of [...listeners]) listener(next);
  }

  function mark(ids: readonly string[]) {
    if (!seen) return;
    // Only of what is still listed, or the list of what was read would grow for ever.
    const listed = new Set(state.items.map(({ id }) => id));
    const read = [...new Set([...seen.read, ...ids])].filter((id) => listed.has(id));
    save({ ...seen, read });
    again();
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (!isClosed) stop ??= start();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        void stop?.();
        stop = null;
      };
    },
    markRead: (id) => mark([id]),
    markAllRead: () => mark(state.items.map(({ id }) => id)),
    async close() {
      isClosed = true;
      await stop?.();
      stop = null;
      await saving;
    },
  };
}
