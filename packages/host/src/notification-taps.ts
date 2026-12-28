import type { CoreHost } from "./core-host.ts";
import type { PushTarget } from "./inbox-push.ts";

export type NotificationTaps = {
  // Also before a workspace is open: the tap can start the app.
  tapped(target: PushTarget): void;
  close(): void;
};

// A tapped notification opens its page, in its workspace. One for an account that has left this phone
// does nothing.
export function createNotificationTaps(options: {
  userId: () => string | null;
  coreHost: Pick<CoreHost, "getSnapshot" | "subscribe">;
  openHosted(workspaceId: string): Promise<void>;
  // The page, and the thread over it.
  show(target: PushTarget): void;
}): NotificationTaps {
  const { userId, coreHost, openHosted, show } = options;
  let waiting: PushTarget | null = null;
  // Its workspace was asked for: another that opens instead ends the wait.
  let isAsked = false;

  function go() {
    const target = waiting;
    const state = coreHost.getSnapshot();
    if (!target || state.kind !== "open") return;
    if (userId() !== target.userId) {
      waiting = null;
      return;
    }
    if (state.core.hosted?.workspaceId === target.workspaceId) {
      waiting = null;
      show(target);
      return;
    }
    if (isAsked) {
      waiting = null;
      return;
    }
    isAsked = true;
    openHosted(target.workspaceId).catch((error: unknown) => {
      if (waiting === target) waiting = null;
      console.warn("Opening a notification", error);
    });
  }

  const off = coreHost.subscribe(go);
  return {
    tapped(target) {
      waiting = target;
      isAsked = false;
      go();
    },
    close: off,
  };
}
