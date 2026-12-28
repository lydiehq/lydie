import type { TrashItem } from "../../entities.ts";
import type { PagePorts } from "../pages/actions.ts";
import { onlyReads } from "../pages/move-rule.ts";
import { createQuestions, failed } from "../pages/questions.ts";
import { createScreen } from "../screen.ts";
import type { LiveEntry, LiveRows, Screen } from "../screen.ts";
import type { TrashAction, TrashEffect, TrashState } from "./contract.ts";

export type TrashPorts = Pick<PagePorts, "writer" | "reads" | "workspaceId" | "hosted"> & {
  // A day as this device writes one: "Jan 5".
  dayText(timestamp: string): string;
  // The trash as the store follows it. Without it, it is read when the screen opens, after what is done here
  // and on `refresh`.
  live?: LiveEntry<LiveRows<TrashItem>>;
  // An entry was restored: for a shell that goes to the page.
  onRestored?(item: TrashItem): void;
};

export type TrashScreen = Screen<TrashState, TrashAction, TrashEffect>;

// The hosted service empties its trash on its own; the notes on this device stay until deleted.
const RETENTION = "Pages in the trash are deleted forever after 30\u00a0days.";

export type Trashed = TrashItem & { canRestore: boolean; canDelete: boolean };

const allowed = (items: readonly TrashItem[]): Trashed[] =>
  items.map((item) => ({ ...item, canRestore: true, canDelete: true }));

type Lists = Pick<TrashPorts, "writer" | "reads" | "workspaceId" | "hosted">;

export async function listTrash({ writer, reads, workspaceId, hosted }: Lists): Promise<Trashed[]> {
  const { items } = await writer.execute("trash.list", { workspaceId });
  return hosted ? withAccess(reads, items) : allowed(items);
}

function withAccess(reads: Lists["reads"], items: readonly TrashItem[]): Promise<Trashed[]> {
  return Promise.all(
    items.map(async (item) => {
      const attachment = item.kind === "attachment";
      const page = attachment ? item.parentId : item.id;
      const [access] = page ? await reads.once("access", { id: page }) : [];
      // Null: the server has not said yet, as for a page made a moment ago.
      const level = access?.level ?? null;
      const edits = !onlyReads(level);
      // Deleting a page for good takes full access; a file goes with the right to edit its page.
      return { ...item, canRestore: edits, canDelete: edits && (attachment || level !== "edit") };
    }),
  );
}

type Entry = Pick<TrashItem, "kind" | "id">;
type Writes = Pick<PagePorts, "writer">;

export async function restoreItem({ writer }: Writes, { kind, id }: Entry): Promise<void> {
  await writer.execute(kind === "document" ? "doc.restore" : "attachment.restore", { id });
}

export async function deleteForever({ writer }: Writes, { kind, id }: Entry): Promise<void> {
  await writer.execute(kind === "document" ? "doc.purge" : "attachment.purge", { id });
}

export async function emptyTrash({
  writer,
  workspaceId,
}: Writes & Pick<PagePorts, "workspaceId">): Promise<void> {
  await writer.execute("trash.empty", { workspaceId });
}

const keyOf = ({ kind, id }: Entry) => `${kind}:${id}`;

export function trashScreen(ports: TrashPorts): TrashScreen {
  const { hosted, dayText, live, reads, onRestored } = ports;
  return createScreen<TrashState, TrashAction, TrashEffect>(({ send, changed }) => {
    const questions = createQuestions(send);
    const fail = failed(send, "That did not work");
    let items: readonly Trashed[] | null = null;
    // Why nothing was ever read.
    let unread: string | null = null;
    let busy = false;
    let asked = 0;

    const show = (found: readonly Trashed[]) => {
      items = found;
      unread = null;
      changed();
    };
    const refused = (error: unknown) => {
      if (items !== null) {
        fail(error);
        return;
      }
      unread = error instanceof Error ? error.message : String(error);
      changed();
    };
    const load = (list: () => Promise<Trashed[]> = () => listTrash(ports)) => {
      const mine = ++asked;
      list().then((found) => {
        if (mine === asked) show(found);
      }, refused);
    };
    const follow = () => {
      const { data, isLoading, error } = live!.getSnapshot();
      if (error) refused(error);
      else if (isLoading) return;
      else if (hosted) load(() => withAccess(reads, data));
      else {
        asked++;
        show(allowed(data));
      }
    };
    // What the store has already is there in the first State.
    if (live && !hosted) follow();
    const act = (run: () => Promise<void>) => {
      if (busy) return;
      busy = true;
      changed();
      run()
        .catch(fail)
        .finally(() => {
          busy = false;
          changed();
          if (!live) load();
        });
    };
    const entry = (key: string) => items?.find((item) => keyOf(item) === key);
    const canEmpty = () => Boolean(items?.length) && items!.every((item) => item.canDelete);

    return {
      state() {
        const count = items?.length ?? 0;
        return {
          phase:
            items === null
              ? unread === null
                ? "loading"
                : "failed"
              : count > 0
                ? "ready"
                : "empty",
          message:
            items === null && unread !== null
              ? `The trash could not be read. ${unread}`
              : items && count === 0
                ? "The trash is empty"
                : null,
          retry: items === null && unread !== null ? "Try again" : null,
          detail:
            items === null || (count > 0 && !hosted)
              ? null
              : hosted
                ? RETENTION
                : "Deleted documents stay here until you delete them forever.",
          busy,
          canEmpty: canEmpty(),
          entries: (items ?? []).map((item) => ({
            id: keyOf(item),
            title: item.title || "Untitled",
            detail: `Deleted ${dayText(item.deletedAt)}${
              item.descendantCount > 0 ? `, with ${item.descendantCount} inside` : ""
            }`,
            canRestore: item.canRestore,
            canDelete: item.canDelete,
          })),
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "refresh":
            load();
            return;
          case "restore": {
            const item = entry(action.entry);
            if (item?.canRestore)
              act(async () => {
                await restoreItem(ports, item);
                onRestored?.(item);
              });
            return;
          }
          case "delete": {
            const item = entry(action.entry);
            if (!item?.canDelete || busy) return;
            questions.ask(
              {
                message: `Delete “${item.title || "Untitled"}” forever?`,
                detail: "This cannot be undone.",
                confirm: "Delete forever",
                destructive: true,
              },
              () => act(() => deleteForever(ports, item)),
            );
            return;
          }
          case "empty": {
            if (!canEmpty() || busy) return;
            const count = items!.length;
            questions.ask(
              {
                message: "Empty the trash?",
                detail: `${count} item${count === 1 ? "" : "s"} will be deleted forever.`,
                confirm: "Empty trash",
                destructive: true,
              },
              () => act(() => emptyTrash(ports)),
            );
            return;
          }
          case "answer":
            questions.answer(action.ask, action.yes);
        }
      },
      connect() {
        if (live) {
          const off = live.subscribe(follow);
          follow();
          return off;
        }
        load();
        return () => {};
      },
    };
  });
}
