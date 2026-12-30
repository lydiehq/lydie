// The comments of a hosted page in its editor. Who may do what with them, and the sheet that lists them,
// is @lydie/contract/screens.
import type { Thread, ThreadAnchor } from "@lydie/contract";
import * as screens from "@lydie/contract/screens";
import type { PageThreads } from "@lydie/contract/screens";
import type { DecorationInput } from "@lydie/plume";

import type { Core } from "../core-host.ts";

export { authorName, mayDelete, pageThreads, threadAccess } from "@lydie/contract/screens";
export type { PageThreads, ThreadAccess } from "@lydie/contract/screens";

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

export const startThread = (
  { runtime }: Writing,
  documentId: string,
  body: string,
  anchor: ThreadAnchor | null,
): Promise<Thread> => screens.startThread(runtime, documentId, body, anchor);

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
