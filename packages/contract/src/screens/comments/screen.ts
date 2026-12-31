import type { Thread, ThreadAnchor } from "../../thread.ts";
import type { Names } from "../collection/values.ts";
import type { PagePorts } from "../pages/actions.ts";
import { ago } from "../pages/ago.ts";
import type { Clock } from "../pages/ago.ts";
import { authorName } from "../pages/people.ts";
import { failed } from "../pages/questions.ts";
import { createAsker } from "../pages/reads.ts";
import { createScreen } from "../screen.ts";
import type { LiveEntry, Screen } from "../screen.ts";
import { buttonTiming, notBack, UNDO } from "../toast.ts";
import type {
  CommentsAction,
  CommentsEffect,
  CommentsField,
  CommentsState,
  CommentsThread,
} from "./contract.ts";
import { mayDelete, mayEdit, pageThreads, startThread, threadAccess } from "./threads.ts";
import type { ThreadAccess } from "./threads.ts";

// What the editor of a page and its sheet of comments tell each other: they are two screens.
export type CommentsView = {
  // The passage a new comment is about.
  draft: ThreadAnchor | null;
  // The thread that is open in the sheet.
  current: string | null;
  // Threads whose passage is not in the page any more.
  unplaced: readonly string[];
  // What was typed and not sent, by its thread; "" is for a new one, and `editOf` for a change to one. A view that keeps it gives it back to the
  // next sheet of the page.
  typed?: Readonly<Record<string, string>>;
};

export type CommentsPorts = Pick<PagePorts, "reads" | "writer" | "hosted"> &
  Clock & {
    context: LiveEntry<{ me: string | null; names: Names }>;
    view: LiveEntry<CommentsView> & { set(next: Partial<CommentsView>): void };
  };
// `thread`: the one it opens with.
export type CommentsOpen = { page: string; thread?: string };
type Said = Pick<Thread, "id" | "createdBy" | "createdAt" | "body">;
export type CommentsScreen = Screen<CommentsState, CommentsAction, CommentsEffect>;

const NONE = { data: [], isLoading: false, error: undefined };
const NOBODY: ThreadAccess = { comment: false, moderate: false };
// The field of a comment of its own, beside those of the threads.
const NEW = "";
const editOf = (comment: string) => `edit:${comment}`;
const oneLine = (text: string) => text.replace(/\s+/g, " ");

export function commentsScreen(
  { page: id, thread: asked }: CommentsOpen,
  ports: CommentsPorts,
): CommentsScreen {
  const { reads, writer, hosted, context, view } = ports;
  return createScreen<CommentsState, CommentsAction, CommentsEffect>(({ send, changed }) => {
    const asker = createAsker(reads, changed);
    const typed = new Map(Object.entries(view.getSnapshot().typed ?? {}));
    const sending = new Set<string>();
    // Nothing was typed there since.
    const sent = new Set<string>();
    // Deleted here, and offered to bring back.
    const deleted = new Set<string>();
    let showsResolved = false;
    let isOpen = false;

    const threads = () => pageThreads(hosted ? asker.ask("threads", { page: id }).data : []);
    const accessNow = (): ThreadAccess => {
      if (!hosted) return NOBODY;
      const page = asker.ask("page", { id }).data[0]?.document;
      const access = asker.ask("access", { id });
      return page && !page.deletedAt && !access.isLoading
        ? threadAccess(access.data[0]?.level)
        : NOBODY;
    };

    const fieldOf = (key: string, label: string, button: string): CommentsField => {
      const text = typed.get(key) ?? "";
      return {
        label,
        button,
        text,
        canSend: text.trim() !== "" && !sending.has(key),
        busy: sending.has(key),
      };
    };

    const editing = ({ id: comment }: Said, may: boolean) => {
      const isEdited = typed.has(editOf(comment));
      const edit = may && isEdited ? fieldOf(editOf(comment), "Edit comment", "Save") : null;
      return { canEdit: may && !isEdited, edit };
    };

    const threadOf = (thread: Thread, access: ThreadAccess): CommentsThread => {
      const { me, names } = context.getSnapshot();
      const { current, unplaced } = view.getSnapshot();
      const open = thread.id === current;
      const said = (each: Said) => ({
        id: each.id,
        by: authorName(each.createdBy, names, me),
        author: each.createdBy,
        when: ago(each.createdAt, ports),
        at: each.createdAt,
        text: each.body,
        ...editing(each, open && mayEdit(each, access, me)),
        canDelete: open && mayDelete(each, access, me),
      });
      const count = thread.replies.length;
      const isResolved = thread.resolvedAt !== null;
      return {
        ...said(thread),
        open,
        passage: thread.anchor && oneLine(thread.anchor.quote),
        passageGone: thread.anchor !== null && unplaced.includes(thread.id),
        replies: open ? thread.replies.map(said) : [],
        replyCount: open || count === 0 ? null : count === 1 ? "1 reply" : `${count} replies`,
        reply: open && access.comment && !isResolved ? fieldOf(thread.id, "Reply", "Reply") : null,
        resolve: open && access.comment ? (isResolved ? "Reopen" : "Resolve") : null,
      };
    };

    // Of those that show: a second tap on "Resolve" is not one on "Reopen".
    const showing = () => {
      const { open, resolved } = threads();
      const isAsked = resolved.some((thread) => thread.id === asked);
      return showsResolved || isAsked ? [...open, ...resolved] : open;
    };
    const threadOn = (key: string) => showing().find((thread) => thread.id === key);
    // One of them was asked for: they stay.
    const canToggle = (resolved: readonly Thread[]) =>
      resolved.length > 0 && !resolved.some((thread) => thread.id === asked);
    const isOpened = (thread: Thread) => thread.id === view.getSnapshot().current;
    // Whether there is a field for it.
    const mayWrite = (key: string) => {
      const thread = key === NEW ? null : threadOn(key);
      if (thread === undefined || !accessNow().comment) return false;
      return thread === null || (isOpened(thread) && thread.resolvedAt === null);
    };

    // A thread or a reply of the one that is open, with its thread.
    const messageOn = (comment: string) => {
      const thread = showing().find(
        ({ id: one, replies }) => one === comment || replies.some((reply) => reply.id === comment),
      );
      if (!thread || !isOpened(thread)) return null;
      const said: Said | undefined =
        thread.id === comment ? thread : thread.replies.find((reply) => reply.id === comment);
      return said ? { thread, said } : null;
    };
    const editable = (comment: string): Said | null => {
      const said = messageOn(comment)?.said;
      return said && mayEdit(said, accessNow(), context.getSnapshot().me) ? said : null;
    };

    const sendComment = (key: string) => {
      const body = (typed.get(key) ?? "").trim();
      if (!body || sending.has(key) || !mayWrite(key)) return;
      const { draft } = view.getSnapshot();
      save(key, body, "The comment could not be saved", () =>
        key === NEW
          ? startThread(writer, id, body, draft).then((made) =>
              view.set({ draft: null, current: made.id }),
            )
          : writer.execute("thread.reply", { threadId: key, body }),
      );
    };
    const save = (key: string, body: string, problem: string, write: () => Promise<unknown>) => {
      sending.add(key);
      changed();
      write()
        .then(
          () => {
            typed.delete(key);
            sent.add(key);
          },
          (error: unknown) => {
            failed(send, problem)(error);
            // The sheet has closed meanwhile, and left out what was on its way.
            if (!isOpen) view.set({ typed: { ...view.getSnapshot().typed, [key]: body } });
          },
        )
        .finally(() => {
          sending.delete(key);
          changed();
        });
    };

    return {
      state() {
        const access = accessNow();
        const { open, resolved } = threads();
        const { isLoading, error, data } = hosted ? asker.ask("threads", { page: id }) : NONE;
        const { draft } = view.getSnapshot();
        const isAsked = resolved.some((thread) => thread.id === asked);
        const shown = showsResolved || isAsked;
        return {
          phase: isLoading ? "loading" : error && data.length === 0 ? "failed" : "ready",
          passage: draft && oneLine(draft.quote),
          compose: access.comment
            ? fieldOf(NEW, draft ? "Add a comment" : "Comment on this page", "Comment")
            : null,
          threads: open.map((thread) => threadOf(thread, access)),
          message:
            isLoading || open.length > 0
              ? null
              : error
                ? `The comments could not be read. ${error.message}`
                : "No open comments",
          resolved:
            resolved.length === 0
              ? null
              : {
                  label: shown ? "Resolved" : `Show resolved (${resolved.length})`,
                  shown,
                  canToggle: canToggle(resolved),
                  threads: shown ? resolved.map((thread) => threadOf(thread, access)) : [],
                },
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "openThread":
            if (threadOn(action.thread)) view.set({ current: action.thread });
            return;
          case "toggleResolved":
            if (!canToggle(threads().resolved)) return;
            showsResolved = !showsResolved;
            changed();
            return;
          case "typeComment":
            if (!mayWrite(action.thread ?? NEW)) return;
            typed.set(action.thread ?? NEW, action.text);
            sent.delete(action.thread ?? NEW);
            changed();
            return;
          case "sendComment":
            sendComment(action.thread ?? NEW);
            return;
          case "editComment": {
            const said = editable(action.comment);
            if (!said || typed.has(editOf(said.id))) return;
            typed.set(editOf(said.id), said.body);
            changed();
            return;
          }
          case "typeEdit": {
            const key = editOf(action.comment);
            if (!typed.has(key) || !editable(action.comment)) return;
            typed.set(key, action.text);
            sent.delete(key);
            changed();
            return;
          }
          case "saveEdit": {
            const key = editOf(action.comment);
            const said = editable(action.comment);
            const body = (typed.get(key) ?? "").trim();
            if (!said || !body || sending.has(key)) return;
            if (body === said.body) {
              typed.delete(key);
              changed();
              return;
            }
            save(key, body, "The comment could not be changed", () =>
              writer.execute("thread.edit", { id: said.id, body }),
            );
            return;
          }
          case "cancelEdit":
            if (sending.has(editOf(action.comment)) || !typed.delete(editOf(action.comment)))
              return;
            changed();
            return;
          case "resolveThread": {
            const thread = threadOn(action.thread);
            if (!thread || !isOpened(thread) || !accessNow().comment) return;
            const resolved = thread.resolvedAt === null;
            writer
              .execute("thread.resolve", { id: action.thread, resolved })
              .catch(failed(send, "The comment could not be changed"));
            return;
          }
          case "deleteComment": {
            const found = messageOn(action.comment);
            const { me } = context.getSnapshot();
            if (!found || !mayDelete(found.said, accessNow(), me)) return;
            const isThread = found.thread.id === action.comment;
            const message = isThread ? "Comment deleted" : "Reply deleted";
            writer.execute("thread.delete", { id: action.comment }).then(
              () => {
                deleted.add(action.comment);
                send({
                  type: "deleted",
                  comment: action.comment,
                  message,
                  undo: UNDO,
                  ...buttonTiming(`deleted ${action.comment}`),
                });
              },
              failed(send, "The comment could not be deleted"),
            );
            return;
          }
          case "undoDelete":
            if (!deleted.delete(action.comment)) return;
            writer
              .execute("thread.restore", { id: action.comment })
              .catch(notBack(send, "The comment could not be brought back"));
        }
      },
      connect() {
        isOpen = true;
        asker.follow();
        const offs = [context.subscribe(changed), view.subscribe(changed)];
        view.set({ current: asked ?? null });
        return () => {
          for (const off of offs) off();
          asker.leave();
          isOpen = false;
          // Only what was written in here: the page can have another sheet.
          const { draft, typed: kept } = view.getSnapshot();
          const left = Object.entries({ ...kept, ...Object.fromEntries(typed) }).filter(
            ([key, text]) => text.trim() !== "" && !sending.has(key) && !sent.has(key),
          );
          // The passage goes with what was typed about it.
          view.set({
            current: null,
            draft: left.some(([key]) => key === NEW) ? draft : null,
            typed: Object.fromEntries(left),
          });
        };
      },
    };
  });
}
