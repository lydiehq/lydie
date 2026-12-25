import { useState, useSyncExternalStore } from "react";

import type { HostedBody, HostedBodyStatus } from "./hosted-body";
import type { HostedWorkspace } from "./hosted-workspace";
import { useCore } from "./react";

type Opened = { body: HostedBody | null; status: HostedBodyStatus };

const CLOSED: Opened = { body: null, status: { kind: "loading" } };

// Open from the first subscriber to the last, which is while its screen is there.
function createBodySource(hosted: HostedWorkspace, documentId: string) {
  let opened = CLOSED;
  return {
    getSnapshot: () => opened,
    subscribe(listener: () => void) {
      const body = hosted.openBody(documentId);
      const show = () => {
        opened = { body, status: body.status.get() };
        listener();
      };
      const off = body.status.subscribe(show);
      show();
      return () => {
        off();
        opened = CLOSED;
        body.close().catch((error: unknown) => console.error("Closing a page", error));
      };
    },
  };
}

// The text of a hosted page. For one page: give a component that shows another a new `key`.
export function useHostedBody(documentId: string): Opened {
  const { hosted } = useCore();
  if (!hosted) throw new Error("useHostedBody needs a hosted workspace");
  const [source] = useState(() => createBodySource(hosted, documentId));
  return useSyncExternalStore(source.subscribe, source.getSnapshot);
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
