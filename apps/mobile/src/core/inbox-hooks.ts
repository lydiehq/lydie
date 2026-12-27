import type { InboxNews } from "@lydie/contract/screens";
import { useSyncExternalStore } from "react";

import { useCore } from "./react";

const NONE: InboxNews = { items: [], unread: 0, isLoading: false, error: undefined };
const never = () => () => {};

// Empty on the notes on this phone: nobody else is there.
export function useInbox(): InboxNews {
  const inbox = useCore().hosted?.inbox;
  return useSyncExternalStore(inbox?.subscribe ?? never, inbox?.get ?? (() => NONE));
}

// How much is unread, for the way into the inbox. Null where there is no inbox.
export function useInboxCount(): number | null {
  const { hosted } = useCore();
  const { unread } = useInbox();
  return hosted ? unread : null;
}
