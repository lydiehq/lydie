import type { PageActionId } from "../page-menu/contract.ts";
import {
  isFavorite,
  pageActions,
  pageLink,
  renamePage,
  restorePage,
  UNTITLED,
} from "../pages/actions.ts";
import { CHOICE_FAILED, createPageDoer } from "../pages/doer.ts";
import type { PageMenuPorts } from "../pages/doer.ts";
import { pageKind } from "../pages/kind.ts";
import { createQuestions, failed } from "../pages/questions.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import { createUndo } from "../toast.ts";
import type { RowActionsAction, RowActionsEffect, RowActionsState } from "./contract.ts";

export type RowActionsScreen = Screen<RowActionsState, RowActionsAction, RowActionsEffect>;

export function rowActionsScreen(ports: PageMenuPorts): RowActionsScreen {
  const { reads, hosted, webUrl, writer } = ports;

  // Read when it is chosen, since nothing follows a row that is only looked at. Null: it is not offered.
  async function look(id: string, action: PageActionId) {
    const when = <T>(on: boolean, read: () => Promise<readonly T[]>) =>
      on ? read() : Promise.resolve([] as readonly T[]);
    const [[found], [access], favorites, collections, [workspace]] = await Promise.all([
      reads.once("page", { id }),
      when(hosted, () => reads.once("access", { id })),
      when(action === "favorite", () => reads.once("favorites", {})),
      when(action === "duplicate", () => reads.once("collections", {})),
      when(hosted && action === "copy-link", () => reads.once("workspace", {})),
    ]);
    if (!found || found.document.deletedAt) return null;
    const { document } = found;
    const { title } = document;
    const favorite = isFavorite(favorites, id);
    const link = workspace ? pageLink(webUrl, workspace, { id, title }) : null;
    const offered = pageActions({
      kind: pageKind(collections, document),
      hosted,
      level: access?.level ?? null,
      favorite,
      link: link !== null,
    });
    return offered.some((each) => each.id === action) ? { title, favorite, link } : null;
  }

  return createScreen<RowActionsState, RowActionsAction, RowActionsEffect>(({ send }) => {
    const questions = createQuestions(send);
    const undo = createUndo(writer, send);
    const run = createPageDoer(ports, send, questions, {
      askName: (page, title) => send({ type: "askName", page, title }),
      // By name: pages can be trashed one after the other, and undone so.
      trashed: (id, title) =>
        undo.offer(
          `Moved “${title.trim() || UNTITLED}” to trash`,
          () => restorePage(ports, id),
          `trashed ${id}`,
        ),
      done() {},
    });
    return {
      state: () => ({}),
      dispatch(action) {
        switch (action.type) {
          case "choose": {
            const { page, action: chosen } = action;
            look(page, chosen).then(
              (now) => now && run(page, chosen, now),
              failed(send, CHOICE_FAILED[chosen]),
            );
            return;
          }
          case "rename": {
            const { page } = action;
            const title = action.title.trim();
            look(page, "rename")
              .then((now) =>
                now && title !== now.title.trim() ? renamePage(ports, page, title) : undefined,
              )
              .catch(failed(send, CHOICE_FAILED.rename));
            return;
          }
          case "answer":
            questions.answer(action.ask, action.yes);
            return;
          case "undoStep":
            undo.take(action.step);
        }
      },
      connect: () => () => {},
    };
  });
}
