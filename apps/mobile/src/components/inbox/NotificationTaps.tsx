import { useEffect, useState } from "react";

import { useOpenPage } from "@/components/use-open-page";
import { openWorkspace } from "@/core/core";
import type { PushTarget } from "@/core/inbox-push";
import { onNotificationTap } from "@/core/inbox-push-native";
import { useCore } from "@/core/react";
import { cloud } from "@/core/session-native";
import { useOpenComments } from "@/core/threads-hooks";

// Survives the move to another workspace, which makes every screen again.
let waiting: PushTarget | null = null;

// Beside the screens: a tapped notification opens its page, in its workspace.
export function NotificationTaps() {
  const { hosted, workspaceId } = useCore();
  const { open } = useOpenPage();
  const openComments = useOpenComments();
  const [taps, setTaps] = useState(0);

  useEffect(
    () =>
      onNotificationTap((target) => {
        waiting = target;
        setTaps((count) => count + 1);
      }),
    [],
  );

  useEffect(() => {
    const target = waiting;
    if (!target) return;
    waiting = null;
    // For an account that has left this phone.
    if (cloud?.session.user()?.id !== target.userId) return;
    if (!hosted || workspaceId !== target.workspaceId) {
      waiting = target;
      openWorkspace({ kind: "hosted", workspaceId: target.workspaceId }).catch((error: unknown) => {
        waiting = null;
        console.warn("Opening a notification", error);
      });
      return;
    }
    open(target.documentId);
    if (target.threadId) openComments(target.documentId, { thread: target.threadId });
    // Only for a tap, and for the workspace it asked for: not each time a function is another one.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [taps, hosted, workspaceId]);

  return null;
}
