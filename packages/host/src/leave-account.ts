import { createSignedOutUsers } from "@lydie/sync";
import type { KeyValueStorage, Session } from "@lydie/sync";

import type { CoreHost } from "./core-host.ts";
import { forgetSignedOut, signOut } from "./hosted-workspace.ts";
import type { AccountCopies } from "./hosted-workspace.ts";
import type { Push } from "./inbox-push.ts";
import type { Passages } from "./passages.ts";

export type AccountOnPhone = {
  session: Session;
  kv: KeyValueStorage;
  copies: AccountCopies;
  coreHost: Pick<CoreHost, "getSnapshot">;
  // Opens the notes on this phone, now and at the next launch.
  openLocal(): Promise<void>;
  // Null: this build has no notifications.
  push: Pick<Push, "turnOff"> | null;
  passages: Pick<Passages, "clear">;
  // Forgets the images and responses the system kept from the network.
  forgetNetwork(): Promise<void> | void;
};

// Everything of the account that leaves the phone with a sign-out. Refuses with UnsentChangesError,
// everything left as it was, when changes would be lost, unless `discard`.
export async function signOutHere(
  account: AccountOnPhone,
  options: { discard?: boolean } = {},
): Promise<void> {
  const { session, kv, copies, coreHost, push, passages } = account;
  const state = coreHost.getSnapshot();
  await signOut({
    session,
    kv,
    copies,
    open: state.kind === "open" ? state.core.hosted : null,
    async leave() {
      // While the session can still tell the server.
      await push?.turnOff();
      passages.clear();
      await account.openLocal();
    },
    ...options,
  });
  await account.forgetNetwork();
}

// After a sign-in: when it is another account than before, the one before leaves the phone too.
export async function accountChanged(
  {
    session,
    kv,
    copies,
    openLocal,
    forgetNetwork,
  }: Pick<AccountOnPhone, "session" | "kv" | "copies" | "openLocal" | "forgetNetwork">,
  previousUserId: string | null,
): Promise<void> {
  if (!previousUserId || session.user()?.id === previousUserId) return;
  await openLocal();
  await forgetNetwork();
  await createSignedOutUsers(kv).add(previousUserId);
  await forgetSignedOut({ session, kv, copies });
}
