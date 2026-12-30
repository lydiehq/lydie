import type { HostedBody, HostedBodyStatus } from "@lydie/sync/pages";

import type { HostedWorkspace } from "./hosted-workspace.ts";

// "slides": the screen begins to leave, and a swipe can still be taken back. "covered": another screen
// is over it. "removed": it is gone.
export type Leaving = "slides" | "covered" | "removed";

export type OpenText = {
  body: HostedBody;
  // To be called at each of them. The slide starts before the view is removed, while it still answers:
  // what was typed last is stored meanwhile, without holding up the swipe. Resolves when it is.
  leaves(how: Leaving): Promise<void>;
};

// The text of a hosted page for its screen.
export function openText(hosted: Pick<HostedWorkspace, "openBody">, pageId: string): OpenText {
  const body = hosted.openBody(pageId);
  let closing: Promise<void> | null = null;
  return {
    body,
    leaves(how) {
      if (closing) return closing;
      if (how !== "removed") return body.flush();
      closing = body.close();
      return closing;
    },
  };
}

const SYNC_WORDS = {
  offline: "Offline. Changes are kept on this phone.",
  "auth-expired": "Sign in again to send your changes. They are kept on this phone.",
};

// What to say about a page's text, or null when there is nothing to say.
export function bodyLine(status: HostedBodyStatus): string | null {
  switch (status.kind) {
    case "loading":
      return null;
    case "offline":
      return "The text of this page is not on this phone yet. It comes when you are online.";
    case "unsent":
      return "This page is still on its way to Lydie Cloud. You can read and edit its text here once it is there.";
    case "gone":
      return [
        status.reason === "deleted"
          ? "This page was deleted."
          : "You no longer have access to this page.",
        ...(status.unsent ? ["What you wrote that was not sent is kept under Workspaces."] : []),
      ].join(" ");
    case "error":
      return `The text of this page could not be shown. ${status.message}`;
    case "read-only":
      if (status.reason !== "unsupported") {
        return [
          status.reason === "access"
            ? "You can read this page, not edit it."
            : "This page is in the trash.",
          ...(status.unsent ? ["What you wrote last was not sent. It is only on this phone."] : []),
        ].join(" ");
      }
      return "This page has something this version of the app cannot edit. Update Lydie, or edit the page on the web.";
    case "ready":
      return status.sync === "offline" || status.sync === "auth-expired"
        ? SYNC_WORDS[status.sync]
        : null;
  }
}
