// Does what was chosen for a page, for the menu over it (`pageMenu`) and for the rows of lists (`rowActions`).
import { trashQuestion } from "../../trash-rule.ts";
import type { PageActionId, PageMenuEffect } from "../page-menu/contract.ts";
import { toastOf, WITHOUT_TEXT } from "../toast.ts";
import {
  asksBeforeTrash,
  duplicateRow,
  newPageInside,
  setFavorite,
  trashPage,
  UNTITLED,
} from "./actions.ts";
import type { PagePorts } from "./actions.ts";
import { failed } from "./questions.ts";
import type { Questions } from "./questions.ts";

export type PageMenuPorts = PagePorts & {
  // The web app, where a page has an address; null for a build that names none.
  webUrl: string | null;
};

type Asked = Extract<
  PageMenuEffect,
  { type: "openPage" | "movePage" | "copy" | "confirm" | "toast" | "haptic" }
>;

export const CHOICE_FAILED: Record<PageActionId, string> = {
  open: "Could not open the page",
  "new-inside": "Could not make a page",
  rename: "Could not rename the page",
  duplicate: "Could not duplicate the page",
  favorite: "Could not change your favorites",
  move: "Could not move the page",
  "copy-link": "Could not copy the link",
  trash: "Could not move the page to the trash",
};

export function createPageDoer(
  ports: PagePorts,
  send: (effect: Asked) => void,
  questions: Questions,
  on: {
    askName(id: string, title: string): void;
    trashed(id: string, title: string): void;
    done(): void;
  },
): (
  id: string,
  action: PageActionId,
  page: { title: string; favorite: boolean; link: string | null },
) => void {
  const toTrash = (id: string, title: string) =>
    trashPage(ports, id).then(() => on.trashed(id, title), failed(send, CHOICE_FAILED.trash));
  return (id, action, { title, favorite, link }) => {
    const fail = failed(send, CHOICE_FAILED[action]);
    switch (action) {
      case "open":
        send({ type: "openPage", page: id, isNew: false });
        return;
      case "new-inside":
        newPageInside(ports, id).then((made) => {
          send({ type: "openPage", page: made.id, isNew: true });
          if (made.withoutText) send(WITHOUT_TEXT);
        }, fail);
        return;
      case "rename":
        // Nobody means to keep that name.
        on.askName(id, title === UNTITLED ? "" : title);
        return;
      case "duplicate":
        duplicateRow(ports, id).then(() => {
          on.done();
          send(toastOf("success", "Duplicated", { key: `duplicated ${id}` }));
        }, fail);
        return;
      case "favorite":
        setFavorite(ports, id, !favorite).catch(fail);
        return;
      case "move":
        send({ type: "movePage", page: id });
        return;
      case "copy-link":
        if (!link) return;
        send({
          type: "copy",
          text: link,
          copied: "Link copied",
          failed: CHOICE_FAILED["copy-link"],
        });
        send({ type: "haptic", style: "success" });
        on.done();
        return;
      case "trash":
        asksBeforeTrash(ports, id)
          .then((asks) => {
            if (!asks) return toTrash(id, title);
            const { message, confirmLabel } = trashQuestion(title);
            questions.ask(
              {
                message,
                detail: "You can restore it from the trash.",
                confirm: confirmLabel,
                destructive: true,
              },
              () => void toTrash(id, title),
            );
            return undefined;
          })
          .catch(fail);
    }
  };
}
