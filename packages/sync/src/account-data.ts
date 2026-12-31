import type { Store } from "@lydie/store";

import type { YjsPersistence } from "./collab/persistence.ts";
import { REJECTED_KEY } from "./sync.ts";
import type { KeyValueStorage } from "./types.ts";

const SIGNED_OUT_KEY = "lydie.signed-out-users";
const DELETED_KEY = "lydie.deleted-users";
// The account this device was last used with.
const HERE_KEY = "lydie.account-here";

// Accounts signed out on this device whose local copy (database, cached page bodies) is still to
// be removed. Removing waits for a moment nothing has the copy open, so it is a list kept until
// then rather than a step of signing out.
// An account deleted on this device is also listed as deleted: its copy goes even with changes the
// server does not have, since nobody can sign in to it again.
export function createSignedOutUsers(kv: KeyValueStorage) {
  const read = async (key: string): Promise<string[]> => {
    try {
      const value = JSON.parse((await kv.get(key)) ?? "[]") as unknown;
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  };
  const write = async (key: string, ids: string[]) => {
    if (ids.length === 0) await kv.delete(key);
    else await kv.set(key, JSON.stringify(ids));
  };
  const add = async (key: string, userId: string) => {
    const ids = await read(key);
    if (!ids.includes(userId)) await write(key, [...ids, userId]);
  };
  return {
    list: () => read(SIGNED_OUT_KEY),
    deleted: () => read(DELETED_KEY),
    async add(userId: string, options?: { deleted?: boolean }) {
      if (options?.deleted) await add(DELETED_KEY, userId);
      await add(SIGNED_OUT_KEY, userId);
    },
    async remove(userId: string) {
      for (const key of [SIGNED_OUT_KEY, DELETED_KEY]) {
        const ids = await read(key);
        if (ids.includes(userId))
          await write(
            key,
            ids.filter((id) => id !== userId),
          );
      }
    },
  };
}

// Whether a copy holds changes the server does not have yet: operations not uploaded, attachment
// bytes not uploaded, page bodies edited offline. Changes it refused count until they are dismissed:
// this copy is the only place that has them.
export async function hasUnsyncedChanges(
  store: Pick<Store, "oplog" | "uploads" | "meta">,
  bodies?: Pick<YjsPersistence, "dirty"> | null,
): Promise<boolean> {
  if (!(await store.oplog.isEmpty())) return true;
  const refused = await store.meta.get(REJECTED_KEY);
  if (refused !== null && refused !== "[]") return true;
  const uploads = await store.uploads.list();
  if (uploads.some((upload) => upload.state !== "uploaded" && upload.state !== "rejected")) {
    return true;
  }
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
// have is kept for that account's next sign-in (as after an expired session), not discarded,
// unless the account was deleted. An account that another one took the place of without signing out
// (its session had ended) counts as signed out.
export async function forgetSignedOutUsers(
  options: ForgetSignedOutOptions,
): Promise<{ removed: string[]; kept: string[] }> {
  const list = createSignedOutUsers(options.kv);
  if (options.currentUserId) {
    const before = await options.kv.get(HERE_KEY);
    if (before !== options.currentUserId) {
      if (before) await list.add(before);
      await options.kv.set(HERE_KEY, options.currentUserId);
    }
  }
  const removed: string[] = [];
  const kept: string[] = [];
  const deleted = new Set(await list.deleted());
  for (const userId of await list.list()) {
    if (userId === options.currentUserId) {
      await list.remove(userId);
      continue;
    }
    try {
      if (!deleted.has(userId) && (await options.unsynced(userId))) {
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
