import type { createScopePreference, WindowScope } from "@lydie/sync";

import { forgetSignedOut, removeOrphans } from "./hosted-workspace.ts";
import type { AccountOnPhone } from "./leave-account.ts";

// The workspace a start opens. Rejects when the account cannot be read, a locked keychain say: opening the
// notes on this phone instead would look like being signed out.
export async function startingScope({
  session,
  kv,
  copies,
  scopes,
  settleInstall,
  local,
}: Pick<AccountOnPhone, "session" | "kv" | "copies"> & {
  scopes: Pick<ReturnType<typeof createScopePreference>, "choose">;
  settleInstall(): Promise<void>;
  local: WindowScope;
}): Promise<WindowScope> {
  await settleInstall();
  const state = await session.load();
  // Not waited for: offline, or on a slow network, what is on the phone opens at once.
  void session.check();
  const { scope } = await scopes.choose(state, local);
  try {
    await forgetSignedOut({ session, kv, copies });
    await removeOrphans({ session, copies });
  } catch (error) {
    // The next start tries again.
    console.warn("Removing what signed-out accounts left", error);
  }
  return scope;
}
