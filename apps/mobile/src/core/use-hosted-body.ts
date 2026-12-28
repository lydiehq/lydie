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

export { bodyLine } from "@lydie/host";
