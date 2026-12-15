// The chat's own screens load on first use: they bring motion and the Markdown renderer, which the
// rest of the app does without. They are fetched once the app is idle where agents can run, so
// opening one rarely waits. Each brings its own Suspense, since the host puts none around them.
import type { TabInfo, ViewProps } from "@lydie/plugin-api";
import { lazy, Suspense } from "react";
import type { ComponentProps, ComponentType, ReactNode } from "react";

const loads = {
  chatView: () => import("./ChatView.tsx"),
  writing: () => import("./Writing.tsx"),
  ask: () => import("./Ask.tsx"),
  start: () => import("./Start.tsx"),
  settings: () => import("./SettingsPage.tsx"),
};

function deferred<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback: ReactNode = null,
): ComponentType<P> {
  const Loaded = lazy(() => load().then((component) => ({ default: component })));
  return function Deferred(props: P) {
    return (
      <Suspense fallback={fallback}>
        <Loaded {...props} />
      </Suspense>
    );
  };
}

// Where a chat goes: the room it will take, so nothing moves when it is in.
const room = <div className="flex min-h-0 grow flex-col" />;

type OverlayProps = { close: () => void; props: unknown };
type PageProps = { path: string | null; navigate(path: string | null): void };

export const ChatView = deferred<ViewProps>(() => loads.chatView().then((m) => m.ChatView), room);
export const Chat = deferred<ComponentProps<typeof import("./ChatView.tsx").Chat>>(
  () => loads.chatView().then((m) => m.Chat),
  room,
);
export const WritingView = deferred<ViewProps>(
  () => loads.writing().then((m) => m.WritingView),
  room,
);
export const AskBox = deferred<OverlayProps>(() => loads.ask().then((m) => m.AskBox));
export const ChatStart = deferred<{ tab: TabInfo }>(() => loads.start().then((m) => m.ChatStart));
export const ChatsSettingsPage = deferred<PageProps>(() =>
  loads.settings().then((m) => m.ChatsSettingsPage),
);

export function preloadChatsUi(): void {
  const idle =
    (globalThis as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback ??
    ((fn: () => void) => setTimeout(fn, 1500));
  idle(() => {
    for (const load of Object.values(loads)) void load().catch(() => {});
  });
}
