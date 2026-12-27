// The comments beside a hosted page, as the web has them: notes and comments look alike, and people
// always write comments. Free of React Native.
import { assembleThreads, parseActorRef, sameAuthor } from "@lydie/contract";
import type { ActorRef, Thread, ThreadAnchor, ThreadRow } from "@lydie/contract";
import type { DecorationInput } from "@lydie/plume";

import type { Core } from "./core-host";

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

const titled = (app: string) =>
  app
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");

// Who wrote something, in words.
export function authorName(
  ref: ActorRef | null,
  names: ReadonlyMap<string, string>,
  userId: string | null,
): string {
  if (!ref) return "Someone";
  const actor = parseActorRef(ref);
  if (actor.type === "system") return "Lydie";
  if (actor.type === "user")
    return actor.id === userId ? "You" : (names.get(actor.id) ?? "Someone");
  const app = titled(actor.app ?? "") || "An agent";
  if (actor.onBehalfOf === userId) return `${app}, for you`;
  const person = names.get(actor.onBehalfOf);
  return person ? `${app}, for ${person}` : app;
}

export type CommentDecoration = Extract<DecorationInput, { quote: unknown }>;

export const COMMENTS_GROUP = "comments";

// The passages to mark in the text, for the engine's `setDecorations("comments", …)`: each names its
// thread. `current` is the one whose thread is open.
export function commentDecorations(
  threads: PageThreads,
  current: string | null,
): CommentDecoration[] {
  return threads.open.flatMap(({ id, anchor }) =>
    anchor ? [{ id, type: "comment", quote: anchor, attrs: { current: id === current } }] : [],
  );
}

type Writing = Pick<Core, "runtime">;

// The passage is stored as the editor read it: the database here has no text to look for it in.
export function startThread(
  { runtime }: Writing,
  documentId: string,
  body: string,
  anchor: ThreadAnchor | null,
): Promise<Thread> {
  return runtime.execute("thread.create", {
    documentId,
    kind: "comment",
    body,
    ...(anchor ? { ...anchor, exact: true } : {}),
  });
}

// The text of a passage was edited: its thread is kept on it. Not something to undo.
export async function followPassages(
  { runtime }: Writing,
  threads: PageThreads,
  passages: readonly ({ id: string } & ThreadAnchor)[],
): Promise<void> {
  for (const { id, ...anchor } of passages) {
    const thread = threads.open.find((open) => open.id === id);
    if (!thread?.anchor || !anchor.quote || thread.anchor.quote === anchor.quote) continue;
    await runtime.execute("thread.setAnchor", { id, anchor }, { history: false });
  }
}
