// What is for the person who is signed in (@lydie/contract/screens), from the store here.
import * as screens from "@lydie/contract/screens";
import type { Inbox } from "@lydie/contract/screens";
import { assignedTo, saidTo } from "@lydie/store";
import type { Store } from "@lydie/store";
import type { Observable, SyncStatus } from "@lydie/sync";

export type { Inbox, InboxItem } from "@lydie/contract/screens";

const LIMIT = 200;

export const createInbox = ({
  store,
  ...rest
}: {
  store: Pick<Store, "live" | "layouts">;
  workspaceId: string;
  userId: string;
  status: Observable<Pick<SyncStatus, "awaitingFirstSync">>;
}): Inbox =>
  screens.createInbox({
    ...rest,
    layouts: store.layouts,
    said: () => store.live(saidTo(rest.workspaceId, rest.userId, { limit: LIMIT })),
    assigned: () => store.live(assignedTo(rest.workspaceId, rest.userId)),
  });
