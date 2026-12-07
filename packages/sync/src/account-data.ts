import type { Store } from "@lydie/store";

import type { YjsPersistence } from "./collab/persistence.ts";
import type { KeyValueStorage } from "./types.ts";

const SIGNED_OUT_KEY = "lydie.signed-out-users";

// Accounts signed out on this device whose local copy (database, cached page bodies) is still to
// be removed. Removing waits for a moment nothing has the copy open, so it is a list kept until
// then rather than a step of signing out.
export function createSignedOutUsers(kv: KeyValueStorage) {
  const read = async (): Promise<string[]> => {
    try {
      const value = JSON.parse((await kv.get(SIGNED_OUT_KEY)) ?? "[]") as unknown;
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  };
  const write = async (ids: string[]) => {
    if (ids.length === 0) await kv.delete(SIGNED_OUT_KEY);
    else await kv.set(SIGNED_OUT_KEY, JSON.stringify(ids));
  };
  return {
    list: read,
    async add(userId: string) {
      const ids = await read();
      if (!ids.includes(userId)) await write([...ids, userId]);
    },
    async remove(userId: string) {
      const ids = await read();
      if (ids.includes(userId)) await write(ids.filter((id) => id !== userId));
    },
  };
}

// Whether a copy holds changes the server does not have yet: operations not uploaded, attachment
// bytes not uploaded, page bodies edited offline.
export async function hasUnsyncedChanges(
  store: Pick<Store, "oplog" | "uploads">,
  bodies?: Pick<YjsPersistence, "dirty"> | null,
): Promise<boolean> {
  if (!(await store.oplog.isEmpty())) return true;
  if ((await store.uploads.list()).some((upload) => upload.state !== "uploaded")) return true;
  return bodies ? (await bodies.dirty()).length > 0 : false;
}

export type ForgetSignedOutOptions = {
  kv: KeyValueStorage;
  // The account signed in (or expired) on this device now: its copy is in use and stays.
  currentUserId: string | null;
  // Whether the account's copy has changes the server does not have. Throws when the copy cannot
  // be read now (it is open elsewhere): it is tried again next time.
  unsynced(userId: string): Promise<boolean>;
  // Removes the account's copy. Throws when it cannot now (open elsewhere).
  remove(userId: string): Promise<void>;
};

// Removes the local copy of every account signed out here. A copy with changes the server does not
// have is kept for that account's next sign-in (as after an expired session), not discarded.
export async function forgetSignedOutUsers(
  options: ForgetSignedOutOptions,
): Promise<{ removed: string[]; kept: string[] }> {
  const list = createSignedOutUsers(options.kv);
  const removed: string[] = [];
  const kept: string[] = [];
  for (const userId of await list.list()) {
    if (userId === options.currentUserId) {
      await list.remove(userId);
      continue;
    }
    try {
      if (await options.unsynced(userId)) {
        kept.push(userId);
      } else {
        await options.remove(userId);
        removed.push(userId);
      }
      await list.remove(userId);
    } catch {
      // Open elsewhere: next time.
    }
  }
  return { removed, kept };
}
