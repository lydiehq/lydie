import { trashQuestion } from "@lydie/contract";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { Alert } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { copyText } from "@/components/copy-text";
import { sayWithoutText } from "@/components/say-without-text";
import { useOpenPage } from "@/components/use-open-page";
import {
  duplicateRow,
  newPageInside,
  restorePage,
  setFavorite,
  trashPage,
} from "@/core/page-actions";
import type { PageActionId } from "@/core/page-actions";
import { renamePage, UNTITLED } from "@/core/pages";
import { useCore } from "@/core/react";
import { toasts } from "@/core/toast";
import { asksBeforeTrash } from "@/core/trash";

type Page = { id: string; title: string };

// `fromSheet`: a screen it opens takes the sheet's place, and the sheet closes when there is nothing
// more to do in it.
export type RunOptions = { fromSheet?: boolean };

// Carries out what was chosen in a page's menu.
export function useRunPageAction({ fromSheet = false }: RunOptions = {}) {
  const core = useCore();
  const router = useRouter();
  const { open: push, prepare, hrefOf } = useOpenPage();
  const open = (id: string, options?: { isNew?: boolean }) => {
    if (!fromSheet) {
      push(id, options);
      return;
    }
    prepare(id);
    router.replace(hrefOf(id, options));
  };
  const done = () => {
    if (fromSheet) router.back();
  };

  const rename = ({ id, title }: Page) => {
    const save = (text?: string) => {
      const next = text?.trim() ?? "";
      if (next === title.trim()) return;
      renamePage(core, id, next).catch(alertFailure("Could not rename the page"));
    };
    Alert.prompt(
      "Rename",
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Save", isPreferred: true, onPress: save },
      ],
      "plain-text",
      title === UNTITLED ? "" : title,
    );
  };

  const trash = async (page: Page) => {
    if (!(await asksBeforeTrash(core, page.id))) {
      moveToTrash(page);
      return;
    }
    const { message, confirmLabel } = trashQuestion(page.title);
    Alert.alert(message, "You can restore it from the trash.", [
      { text: "Cancel", style: "cancel" },
      { text: confirmLabel, style: "destructive", onPress: () => moveToTrash(page) },
    ]);
  };

  const moveToTrash = ({ id }: Page) => {
    trashPage(core, id).then(
      () =>
        toasts.show({
          message: "Moved to trash",
          action: {
            label: "Undo",
            run: () => {
              restorePage(core, id).catch(alertFailure("Could not restore the page"));
            },
          },
        }),
      alertFailure("Could not move the page to the trash"),
    );
  };

  return (action: PageActionId, page: Page, now: { favorite: boolean; link: string | null }) => {
    switch (action) {
      case "open":
        open(page.id);
        return;
      case "new-inside":
        newPageInside(core, page.id).then((made) => {
          open(made.id, { isNew: true });
          sayWithoutText(made);
        }, alertFailure("Could not make a page"));
        return;
      case "rename":
        rename(page);
        return;
      case "duplicate":
        duplicateRow(core, page.id).then(done, alertFailure("Could not duplicate the page"));
        return;
      case "favorite":
        setFavorite(core, page.id, !now.favorite).catch(
          alertFailure("Could not change your favorites"),
        );
        return;
      case "move":
        router[fromSheet ? "replace" : "push"]({
          pathname: "/move-page",
          params: { page: page.id },
        });
        return;
      case "copy-link":
        if (!now.link) return;
        copyText(now.link).then(
          () => toasts.show({ message: "Link copied", kind: "success" }),
          alertFailure("Could not copy the link"),
        );
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        done();
        return;
      case "trash":
        trash(page).catch(alertFailure("Could not move the page to the trash"));
    }
  };
}
