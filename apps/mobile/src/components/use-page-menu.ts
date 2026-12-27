import { pageMenuScreen } from "@lydie/contract/screens";
import type {
  PageActionId,
  PageMenuEffect,
  PageMenuOptions,
  PageMenuScreen,
  PageMenuState,
} from "@lydie/contract/screens";
import { useRouter } from "expo-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Alert } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { copyText } from "@/components/copy-text";
import { askFirst, feel, showToast, unhandled } from "@/components/effects";
import { useOpenPage } from "@/components/use-open-page";
import type { Core } from "@/core/core-host";
import { portsOf } from "@/core/page-hooks";
import { useCore } from "@/core/react";
import { cloudUrl } from "@/core/session";
import { toasts } from "@/core/toast";

// Written out in full: Metro replaces it with the setting when it bundles.
const WEB_URL = cloudUrl(process.env.EXPO_PUBLIC_LYDIE_WEB_URL);

export const SYMBOLS = {
  open: { ios: "arrow.up.forward", android: "open_in_new" },
  "new-inside": { ios: "plus", android: "add" },
  rename: { ios: "pencil", android: "edit" },
  duplicate: { ios: "plus.square.on.square", android: "content_copy" },
  favorite: { ios: "star", android: "star" },
  move: { ios: "folder", android: "folder" },
  "copy-link": { ios: "link", android: "link" },
  trash: { ios: "trash", android: "delete" },
} as const satisfies Record<PageActionId, { ios: string; android: string }>;

export const openPageMenu = (core: Core, id: string, options: PageMenuOptions): PageMenuScreen =>
  pageMenuScreen(id, { ...portsOf(core), webUrl: WEB_URL }, options);

// What it asks for that is the same on a row and in the sheet.
function perform(
  effect: Exclude<PageMenuEffect, { type: "openPage" | "goUp" | "movePage" | "done" }>,
  { dispatch }: PageMenuScreen,
) {
  switch (effect.type) {
    case "askName":
      Alert.prompt(
        "Rename",
        undefined,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Save",
            isPreferred: true,
            onPress: (title?: string) => dispatch({ type: "rename", title: title ?? "" }),
          },
        ],
        "plain-text",
        effect.title,
      );
      return;
    case "copy":
      copyText(effect.text).then(
        () => toasts.show({ message: effect.copied, kind: "success" }),
        alertFailure(effect.failed),
      );
      return;
    case "trashed":
      toasts.show({
        message: effect.message,
        action: { label: effect.undo, run: () => dispatch({ type: "undo" }) },
      });
      return;
    case "confirm":
      askFirst(effect, dispatch);
      return;
    case "toast":
      showToast(effect);
      return;
    case "haptic":
      feel(effect);
      return;
    default:
      unhandled(effect);
  }
}

// Does what a page's menu asks for. It is not taken off with the row or the sheet: the toast that
// offers Undo can outlast both.
export function usePageMenuEffects(
  screen: PageMenuScreen | null,
  go: {
    open: (id: string, isNew: boolean) => void;
    up: (id: string) => void;
    move: (id: string) => void;
    done: () => void;
  },
) {
  const follow = (of: PageMenuScreen) =>
    of.onEffect((effect) => {
      switch (effect.type) {
        case "openPage":
          go.open(effect.page, effect.isNew);
          return;
        case "goUp":
          go.up(effect.page);
          return;
        case "movePage":
          go.move(effect.page);
          return;
        case "done":
          go.done();
          return;
        default:
          perform(effect, of);
      }
    });
  useEffect(() => {
    if (screen) follow(screen);
  });
  return follow;
}

const UNASKED: PageMenuState = {
  phase: "loading",
  message: null,
  title: "",
  section: null,
  above: [],
  favorite: false,
  actions: [],
};
const never = () => () => {};

// The menu of a page in a list. Reads nothing until `asked`; `actions` is null until it is known what
// can be done.
export function usePageMenu(id: string, kind: PageMenuOptions["kind"], asked: boolean) {
  const core = useCore();
  const router = useRouter();
  const { open } = useOpenPage();
  const [held, setHeld] = useState<{ id: string; screen: PageMenuScreen } | null>(null);
  const make = () => openPageMenu(core, id, { place: false, ...(kind ? { kind } : {}) });
  if (asked && held?.id !== id) setHeld({ id, screen: make() });
  const screen = held?.id === id ? held.screen : null;
  const state = useSyncExternalStore(
    screen?.subscribe ?? never,
    screen ? () => screen.state : () => UNASKED,
  );
  const follow = usePageMenuEffects(screen, {
    open: (page, isNew) => open(page, { isNew }),
    up: (page) => open(page),
    move: (page) => router.push({ pathname: "/move-page", params: { page } }),
    done: () => {},
  });
  const choose = (action: PageActionId) => {
    const of = screen ?? make();
    if (!screen) follow(of);
    of.dispatch({ type: "choose", action });
  };
  return {
    actions: state.phase === "ready" ? state.actions : null,
    favorite: state.favorite,
    choose,
  };
}
