import { trashQuestion } from "../../trash-rule.ts";
import {
  asksBeforeTrash,
  duplicateRow,
  isFavorite,
  newPageInside,
  pageActions,
  pageLink,
  renamePage,
  restorePage,
  setFavorite,
  trashPage,
  UNTITLED,
} from "../pages/actions.ts";
import type { PagePorts } from "../pages/actions.ts";
import { pageKind } from "../pages/kind.ts";
import { crumbOf, placesOf } from "../pages/places.ts";
import { createQuestions, failed } from "../pages/questions.ts";
import { createAsker } from "../pages/reads.ts";
import type { PageKind } from "../schema.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import { buttonTiming, notBack, toastOf, UNDO, WITHOUT_TEXT } from "../toast.ts";
import type { PageActionId, PageMenuAction, PageMenuEffect, PageMenuState } from "./contract.ts";

export type PageMenuPorts = PagePorts & {
  // The web app, where a page has an address; null for a build that names none.
  webUrl: string | null;
};

export type PageMenuOptions = {
  // Where the list knows it already.
  kind?: PageKind;
  // Also where the page is, which a menu on a row does not say.
  place?: boolean;
};

export type PageMenuScreen = Screen<PageMenuState, PageMenuAction, PageMenuEffect>;

export function pageMenuScreen(
  id: string,
  ports: PageMenuPorts,
  { kind: known, place: saysPlace = true }: PageMenuOptions = {},
): PageMenuScreen {
  const { reads, hosted, tree, webUrl } = ports;
  return createScreen<PageMenuState, PageMenuAction, PageMenuEffect>(({ send, changed }) => {
    const asker = createAsker(reads, changed);
    const questions = createQuestions(send);
    const fails = (message: string) => failed(send, message);

    const now = () => {
      const page = asker.ask("page", { id });
      const document = page.data[0]?.document;
      const collections = known ? null : asker.ask("collections", {});
      const kind =
        known ??
        (document && !collections?.isLoading ? pageKind(collections!.data, document) : null);
      const access = hosted ? asker.ask("access", { id }) : null;
      const workspace = hosted ? asker.ask("workspace", {}).data[0] : undefined;
      const title = document?.title ?? "";
      return {
        title,
        kind,
        isLoading:
          page.isLoading || (collections?.isLoading ?? false) || (access?.isLoading ?? false),
        error: document ? undefined : page.error,
        isGone: !page.isLoading && !page.error && (!document || document.deletedAt !== null),
        level: access?.isLoading ? undefined : (access?.data[0]?.level ?? null),
        favorite: isFavorite(asker.ask("favorites", {}).data, id),
        link: workspace ? pageLink(webUrl, workspace, { id, title }) : null,
      };
    };

    const place = () =>
      saysPlace ? placesOf(asker.ask("paths", { ids: [id] }).data, tree).get(id)?.place : undefined;
    const above = () => place()?.above.map(crumbOf) ?? [];
    const offered = () => {
      const { kind, isGone, level, favorite, link } = now();
      return kind && !isGone
        ? pageActions({ kind, hosted, level, favorite, link: link !== null })
        : [];
    };
    // A swipe can come before it is known what this person may do; the store refuses what they may not.
    const may = (action: PageActionId) =>
      now().isLoading || offered().some(({ id: each }) => each === action);
    // An undo was offered.
    let trashed = false;

    const toTrash = () => {
      trashPage(ports, id).then(() => {
        trashed = true;
        send({
          type: "trashed",
          message: "Moved to trash",
          undo: UNDO,
          ...buttonTiming(`trashed ${id}`),
        });
      }, fails("Could not move the page to the trash"));
    };

    const choose = (action: PageActionId) => {
      const { title, favorite, link } = now();
      if (!may(action)) return;
      switch (action) {
        case "open":
          send({ type: "openPage", page: id, isNew: false });
          return;
        case "new-inside":
          newPageInside(ports, id).then((made) => {
            send({ type: "openPage", page: made.id, isNew: true });
            if (made.withoutText) send(WITHOUT_TEXT);
          }, fails("Could not make a page"));
          return;
        case "rename":
          send({ type: "askName", title: title === UNTITLED ? "" : title });
          return;
        case "duplicate": {
          duplicateRow(ports, id).then(() => {
            send({ type: "done" });
            send(toastOf("success", "Duplicated", { key: `duplicated ${id}` }));
          }, fails("Could not duplicate the page"));
          return;
        }
        case "favorite":
          setFavorite(ports, id, !favorite).catch(fails("Could not change your favorites"));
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
            failed: "Could not copy the link",
          });
          send({ type: "haptic", style: "success" });
          send({ type: "done" });
          return;
        case "trash":
          asksBeforeTrash(ports, id)
            .then((asks) => {
              if (!asks) return toTrash();
              const { message, confirmLabel } = trashQuestion(title);
              questions.ask(
                {
                  message,
                  detail: "You can restore it from the trash.",
                  confirm: confirmLabel,
                  destructive: true,
                },
                toTrash,
              );
              return undefined;
            })
            .catch(fails("Could not move the page to the trash"));
      }
    };

    return {
      state() {
        const { title, isLoading, isGone, error, favorite } = now();
        return {
          phase: isGone ? "gone" : error ? "failed" : isLoading ? "loading" : "ready",
          message: error ? `This page could not be read. ${error.message}` : null,
          title,
          section: place()?.section ?? null,
          above: above(),
          favorite,
          actions: offered(),
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "choose":
            choose(action.action);
            return;
          case "rename": {
            const title = action.title.trim();
            if (!may("rename")) return;
            if (title === now().title.trim()) return;
            renamePage(ports, id, title).catch(fails("Could not rename the page"));
            return;
          }
          case "answer":
            questions.answer(action.ask, action.yes);
            return;
          case "undo":
            if (!trashed) return;
            trashed = false;
            restorePage(ports, id).catch(notBack(send, "Could not restore the page"));
            return;
          case "goUp":
            if (above().some((crumb) => crumb.id === action.page))
              send({ type: "goUp", page: action.page });
        }
      },
      connect() {
        asker.follow();
        // What its section is called.
        const off = saysPlace ? tree.subscribe(changed) : () => {};
        return () => {
          off();
          asker.leave();
        };
      },
    };
  });
}
