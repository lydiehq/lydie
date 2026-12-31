// The comments beside a hosted page, as the web has them: notes and comments look alike, and people
// always write comments.
import type { ActorRef } from "../../entities.ts";
import { parseActorRef } from "../../entities.ts";
import { assembleThreads, sameAuthor } from "../../thread.ts";
import type { Thread, ThreadAnchor, ThreadRow } from "../../thread.ts";
import type { Writer } from "../screen.ts";

export type PageThreads = { open: Thread[]; resolved: Thread[] };

// Oldest first. The marks earlier versions left on what an agent wrote are not comments.
export function pageThreads(rows: readonly ThreadRow[]): PageThreads {
  const threads = assembleThreads(rows).filter((thread) => thread.kind !== "edit");
  return {
    open: threads.filter((thread) => thread.resolvedAt === null),
    resolved: threads.filter((thread) => thread.resolvedAt !== null),
  };
}

// What the server lets someone with this access do. Undefined: the page has no access row, because it was
// made on this phone and has not been sent.
export type ThreadAccess = { comment: boolean; moderate: boolean };

export function threadAccess(level: string | null | undefined): ThreadAccess {
  const moderate = !level || level === "edit" || level === "full";
  return { comment: moderate || level === "comment", moderate };
}

// Someone's own, or anyone's for who may edit the page.
export const mayDelete = (
  { createdBy }: { createdBy: ActorRef | null },
  access: ThreadAccess,
  userId: string | null,
): boolean => access.comment && (access.moderate || sameAuthor(createdBy, userId));

// Only what the person wrote themselves: the server would also take new words for what an agent said for them.
export const mayEdit = (
  { createdBy }: { createdBy: ActorRef | null },
  access: ThreadAccess,
  userId: string | null,
): boolean =>
  access.comment &&
  createdBy !== null &&
  parseActorRef(createdBy).type !== "agent" &&
  sameAuthor(createdBy, userId);

// The passage is stored as the editor read it: the database here has no text to look for it in.
export function startThread(
  writer: Pick<Writer, "execute">,
  documentId: string,
  body: string,
  anchor: ThreadAnchor | null,
): Promise<Thread> {
  return writer.execute("thread.create", {
    documentId,
    kind: "comment",
    body,
    ...(anchor ? { ...anchor, exact: true } : {}),
  });
}
