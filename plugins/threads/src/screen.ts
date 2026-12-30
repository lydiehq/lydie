// The comments of a page as every platform has them (the shared screen `comments`), beside this editor. The
// driver decides what they say and who may do what; where a passage is in the text stays the editor's, and
// Margin.tsx puts each card there by its thread's id.
import { LOCAL_USER_ID } from "@lydie/plugin-api";
import type { AppApi, Backend } from "@lydie/plugin-api";
import type { Editor } from "@lydie/plugin-api/editor";
import { commentsScreen, showToast, unhandled } from "@lydie/plugin-api/screens";
import type {
  CommentsAction,
  CommentsEffect,
  CommentsPorts,
  CommentsState,
  CommentsView,
  ScreenDef,
} from "@lydie/plugin-api/screens";

import { activeOf, threadsKey, threadsState } from "./extension.ts";
import type { ThreadsMeta } from "./extension.ts";
import { anchorAt, docText } from "./text.ts";

export type CommentsDef = ScreenDef<string, CommentsState, CommentsAction, CommentsEffect>;

function setMeta(editor: Editor, meta: ThreadsMeta) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(threadsKey, meta).setMeta("addToHistory", false));
}

export function openThread(editor: Editor, id: string | null) {
  setMeta(editor, { open: id });
}

// Ends the comment being written, sent or cancelled.
export function closeDraft(editor: Editor) {
  if (editor.isDestroyed) return;
  const { focus } = threadsState(editor.state);
  if (focus.kind !== "drafting") return;
  setMeta(editor, { closeDraft: focus.seq });
  editor.view.focus();
}

function read(editor: Editor): CommentsView {
  const { focus, missing } = threadsState(editor.state);
  return {
    current: activeOf(focus),
    unplaced: [...missing],
    // As the text reads when it is asked for: it may be edited while the comment is written.
    get draft() {
      if (focus.kind !== "drafting" || !focus.anchor) return null;
      const now = editor.isDestroyed ? focus : threadsState(editor.state).focus;
      const range = now.kind === "drafting" && now.seq === focus.seq ? now.range : null;
      return (range && anchorAt(docText(editor.state.doc), range)) ?? focus.anchor;
    },
  };
}

const keyOf = (editor: Editor) => {
  const { focus, missing } = threadsState(editor.state);
  const at = focus.kind === "open" ? focus.id : focus.kind === "drafting" ? focus.seq : "";
  return `${focus.kind} ${at} ${[...missing].join()}`;
};

export function viewOf(editor: Editor): CommentsPorts["view"] {
  let kept = { key: keyOf(editor), view: read(editor) };
  return {
    getSnapshot() {
      const key = keyOf(editor);
      if (key !== kept.key) kept = { key, view: read(editor) };
      return kept.view;
    },
    subscribe(listener) {
      // Its own: that somebody has read the view meanwhile is not that this listener was told.
      let last = keyOf(editor);
      const told = () => {
        const key = keyOf(editor);
        if (key === last) return;
        last = key;
        listener();
      };
      editor.on("transaction", told);
      return () => editor.off("transaction", told);
    },
    set(next) {
      if (next.draft === null) closeDraft(editor);
      if (next.current !== undefined && next.current !== read(editor).current)
        openThread(editor, next.current);
    },
  };
}

function peopleOf(backend: Backend, app: Pick<AppApi, "services">): CommentsPorts["context"] {
  const members = backend.live("workspace.members", { workspaceId: backend.info.workspaceId });
  const account = app.services?.account?.state.get();
  const me = account && account.status !== "signed-out" ? account.user.id : LOCAL_USER_ID;
  let of = members.getSnapshot().data;
  const named = () => ({
    me,
    names: new Map(of.map((m) => [m.userId, m.userName ?? m.userEmail ?? "Someone"])),
  });
  let now = named();
  return {
    subscribe: members.subscribe,
    getSnapshot() {
      const { data } = members.getSnapshot();
      if (data !== of) {
        of = data;
        now = named();
      }
      return now;
    },
  };
}

const dayText = (timestamp: string) => {
  const day = new Date(timestamp);
  const isThisYear = day.getFullYear() === new Date().getFullYear();
  return day.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(isThisYear ? {} : { year: "numeric" }),
  });
};

const defs = new WeakMap<Editor, CommentsDef>();

// One for each editor, which is part of what the screen is opened over.
export function commentsBeside(editor: Editor): CommentsDef {
  let def = defs.get(editor);
  if (!def) defs.set(editor, (def = beside(editor)));
  return def;
}

const beside = (editor: Editor): CommentsDef => ({
  open: (page, { app, backend, ...ports }) =>
    commentsScreen(
      { page },
      {
        ...ports,
        // On the web a workspace of this browser has comments too: the person's own.
        hosted: true,
        now: () => Date.now(),
        dayText,
        context: peopleOf(backend, app),
        view: viewOf(editor),
      },
    ),
  perform(effect, { app, dispatch }) {
    switch (effect.type) {
      case "deleted":
        return app.notify({
          title: effect.message,
          action: {
            label: effect.undo,
            onPress: () => dispatch({ type: "undoDelete", comment: effect.comment }),
          },
        });
      case "toast":
        return showToast(app, effect);
      default:
        return unhandled(effect);
    }
  },
});
