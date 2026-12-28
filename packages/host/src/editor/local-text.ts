import { queries } from "@lydie/store";

import type { Core } from "../core-host.ts";
import type { Leaving } from "../page-text.ts";
import { saveBody } from "../pages.ts";
import { createPlumeSession, saveDocument, saveReported, undrawnNode } from "./plume-session.ts";
import type { Saved } from "./plume-session.ts";

// The native view of a page on this phone. It is asked, one question at a time, and answers until `close`,
// also after its screen is gone.
export type LocalView = {
  // Shows this document (ProseMirror JSON), unless there are edits it has not told of: it answers with those.
  load(json: string): Promise<{ loaded: boolean; changes: string | null }>;
  // What was typed and not told yet (`Session.changes()`), or null.
  flush(): Promise<string | null>;
  document(): Promise<string | null>;
  close(): Promise<void>;
};

export type LocalTextState = {
  shown: boolean;
  // The first kind of block the view cannot draw: the page is only to be read.
  undrawn: string | null;
};

export type LocalText = {
  state(): LocalTextState;
  // The view says by itself what was typed, a moment after.
  changed(changes: string): void;
  // Resolves when all that was typed is stored, or could not be.
  leaves(how: Leaving): Promise<void>;
};

type Shared = Pick<Core, "store" | "runtime" | "live" | "hosted">;

// Bodies whose write failed, by page, while the app runs: they are written again at the next occasion, and
// shown when the page is opened again.
const unwritten = new Map<string, string>();

export function openLocalText(
  core: Shared,
  pageId: string,
  view: LocalView,
  options: { onChange(): void; onError(message: string): void },
): LocalText {
  const session = createPlumeSession();
  const entry = core.live.get(queries.getDoc(pageId));
  let state: LocalTextState = { shown: false, undrawn: null };
  let isOver = false;
  // Everything that reads the view or writes the body, one after the other.
  let queue = Promise.resolve();
  const then = (work: () => Promise<void>) =>
    (queue = queue.then(work).catch((error: unknown) => {
      options.onError(error instanceof Error ? error.message : String(error));
    }));

  async function write() {
    const markdown = unwritten.get(pageId);
    if (markdown === undefined) return;
    await saveBody(core as Core, pageId, markdown);
    if (unwritten.get(pageId) === markdown) unwritten.delete(pageId);
  }
  async function saved(result: { saved: Saved } | { error: string }) {
    if ("error" in result) throw new Error(result.error);
    if (result.saved) unwritten.set(pageId, result.saved.markdown);
    await write();
  }
  const save = async (changes: string) =>
    saved(
      await saveReported(session, { id: pageId, changes }, async () => {
        const json = await view.document();
        return json === null ? null : { id: pageId, json };
      }),
    );

  function body(): string | null {
    const [found] = entry.getSnapshot().data;
    return found ? (unwritten.get(pageId) ?? found.body?.markdown ?? "") : null;
  }
  async function show() {
    const markdown = body();
    if (isOver || markdown === null || session.isShown(pageId, markdown)) return;
    const undrawn = state.shown ? state.undrawn : undrawnNode(markdown);
    const { loaded, changes } = await view.load(session.documentFor(pageId, markdown).json);
    if (!loaded) {
      // What is being typed wins over what came from elsewhere.
      if (changes) await save(changes);
      return;
    }
    session.opened(pageId, markdown);
    state = { shown: true, undrawn };
    options.onChange();
    const kept = session.kept(pageId);
    if (kept) await saved(saveDocument(session, kept));
    else await write();
  }

  const off = entry.subscribe(() => void then(show));
  void then(show);

  return {
    state: () => state,
    changed: (changes) => void then(() => save(changes)),
    leaves(how) {
      if (isOver) return queue;
      if (how === "removed") {
        isOver = true;
        off();
      }
      void then(async () => {
        const changes = await view.flush();
        if (changes) await save(changes);
        else await write();
      });
      return how === "removed" ? then(() => view.close()) : queue;
    },
  };
}
