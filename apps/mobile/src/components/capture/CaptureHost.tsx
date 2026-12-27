import { queries } from "@lydie/store";
import * as QuickActions from "expo-quick-actions";
import { useRouter } from "expo-router";
import type { Href } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { captureQueue, onShowHeld } from "@/core/capture";
import { publishDestinations, publishPages, shortcuts } from "@/core/capture-native";
import { WIDGET_PAGES, widgetPages } from "@/core/capture-widget";
import { useAccount, useCore, useLive } from "@/core/react";

// iOS has them from app.json, also before the first start.
const ANDROID_ACTIONS = [
  { id: "new", title: "New note", params: { href: "/capture-new" } },
  { id: "search", title: "Search", params: { href: "/capture-search" } },
];

let startedWith = Platform.OS === "android" ? QuickActions.initial : undefined;

const warn = (what: string) => (error: unknown) => console.warn(what, error);

// What reaches the app from outside it, and what it tells the widgets and the share sheet. Draws nothing.
export function CaptureHost() {
  const core = useCore();
  const router = useRouter();
  const account = useAccount();

  useEffect(() => {
    onShowHeld(() => router.push("/capture" as Href));
    const go = (href: unknown) => {
      if (href !== "/capture-new" && href !== "/capture-search") return;
      if (router.canDismiss()) router.dismissAll();
      router.push(href as Href);
    };
    if (Platform.OS === "android") {
      QuickActions.setItems(ANDROID_ACTIONS).catch(warn("Quick actions"));
      const first = setTimeout(() => {
        go(startedWith?.params?.href);
        startedWith = undefined;
      }, 0);
      const subscription = QuickActions.addListener((action) => go(action.params?.href));
      return () => {
        clearTimeout(first);
        subscription.remove();
      };
    }
    const take = () => go(shortcuts.take());
    // The router takes nothing before the navigator is there.
    const first = setTimeout(take, 0);
    const unsubscribe = shortcuts.subscribe(take);
    return () => {
      clearTimeout(first);
      unsubscribe();
    };
  }, [router]);

  useEffect(() => {
    const drain = () => void captureQueue?.drain().catch(warn("The share sheet's queue"));
    drain();
    publishDestinations(core).catch(warn("The share sheet's places"));
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") drain();
    });
    return () => foreground.remove();
  }, [core, account.status]);

  const opened = useSyncExternalStore(core.tree.subscribe, core.tree.opened);
  const ids = opened.slice(0, 2 * WIDGET_PAGES).map(({ id }) => id);
  const known = useLive(queries.documentsById(ids));
  const changed = useLive(queries.recent(core.workspaceId, { limit: 2 * WIDGET_PAGES }));
  const isLoading = known.isLoading || changed.isLoading;
  const pages = JSON.stringify(widgetPages(opened, known.data, changed.data));
  const hosted = core.hosted !== null;
  useEffect(() => {
    if (isLoading) return;
    publishPages({ hosted, pages: JSON.parse(pages) }).catch(warn("The widgets' pages"));
  }, [isLoading, hosted, pages]);

  return null;
}
