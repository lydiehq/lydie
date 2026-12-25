// A phone for the tests: a keychain and a folder of databases that outlive each launch, and a
// network that can be cut.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore } from "@lydie/store/node";
import { createScopePreference, hostedDatabaseName } from "@lydie/sync";

import { openHostedWorkspace } from "./hosted-workspace";
import type { AccountCopies, HostedWorkspace } from "./hosted-workspace";
import { createMobileSession, createSecrets } from "./session";

export function createPhone(baseUrl: string) {
  const dir = mkdtempSync(join(tmpdir(), "lydie-phone-"));
  const keychain = new Map<string, string>();
  const kv = createSecrets({
    getItemAsync: async (key) => keychain.get(key) ?? null,
    setItemAsync: async (key, value) => void keychain.set(key, value),
    deleteItemAsync: async (key) => void keychain.delete(key),
  });
  const open = new Set<HostedWorkspace>();
  const path = (name: string) => join(dir, name);
  const copies: AccountCopies = {
    exists: async (userId) => existsSync(path(hostedDatabaseName(userId))),
    open: (userId) => openNodeStore({ path: path(hostedDatabaseName(userId)), mode: "synced" }),
    async remove(userId) {
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(path(hostedDatabaseName(userId)) + suffix, { force: true });
      }
    },
  };
  const phone = {
    online: true,
    dir,
    keychain,
    kv,
    copies,
    scopes: createScopePreference(kv),
    // A new process: only the keychain and the databases are left of the one before.
    launch: () =>
      createMobileSession({
        baseUrl,
        secrets: kv,
        fetch: (input, init) =>
          phone.online ? fetch(input, init) : Promise.reject(new TypeError("Network down")),
        version: "0.1.0",
        system: "iPhone",
      }),
    async openWorkspace(session: ReturnType<typeof createMobileSession>, workspaceId: string) {
      const hosted = await openHostedWorkspace({
        session,
        workspaceId,
        openStore: ({ dbFilename, mode }) => openNodeStore({ path: path(dbFilename), mode }),
      });
      open.add(hosted);
      return hosted;
    },
    async dispose() {
      for (const hosted of open) await hosted.close().catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return phone;
}

export type Phone = ReturnType<typeof createPhone>;

export async function until<T>(
  read: () => T | Promise<T>,
  what: string,
  timeoutMs = 30_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
