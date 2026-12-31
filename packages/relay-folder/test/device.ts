import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { nodeVaultFiles, openVault } from "@lydie/bridge-fs";
import type { FileConflict, Vault, VaultFiles } from "@lydie/bridge-fs";
import { memoryVaultFiles } from "@lydie/bridge-fs/memory";
import { fileNote, SyncClient } from "@lydie/relay";
import type { Placement } from "@lydie/relay";
import type { TestRelay } from "@lydie/relay/testing";

import { FolderPeer, materialise } from "../src/index.ts";
import type { Agreed } from "../src/index.ts";

export const WORKSPACE_ID = "0193a7c0-0000-7000-8000-00000000c0de";

export type Device = {
  name: string;
  files: VaultFiles;
  vault: Vault;
  client: SyncClient;
  peer: FolderPeer;
  conflicts: FileConflict[];
  errors: unknown[];
  online(): void;
  offline(): void;
  // Another program changes a file: null leaves it.
  edit(path: string, change: (text: string) => string | null): Promise<boolean>;
  // Every file but `.lydie/`, path → text.
  folder(): Promise<Record<string, string>>;
  close(): Promise<void>;
};

export type DeviceOptions = {
  // In a real folder, on memory files otherwise.
  disk?: boolean;
  watch?: boolean;
  placement?: (client: SyncClient) => Placement;
};

const scratch: string[] = [];

export function cleanup(): void {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
}

// Changes one at a time, so that no other program gets between the last look at a file and the
// rename that replaces it: no disk offers the two as one step, and nobody could keep that edit.
function inTurn(files: VaultFiles): VaultFiles {
  let turn: Promise<unknown> = Promise.resolve();
  const alone = <T>(run: () => Promise<T>): Promise<T> => {
    const done = turn.then(run);
    turn = done.catch(() => {});
    return done;
  };
  const { write, move, remove } = files;
  const replace: NonNullable<VaultFiles["replace"]> =
    files.replace ??
    (async (path, data, seen) => {
      const now = await files.stat(path);
      const same = now && seen ? now.mtime === seen.mtime && now.size === seen.size : now === seen;
      return same ? write(path, data) : null;
    });
  return Object.assign(files, {
    write: (...args: Parameters<typeof write>) => alone(() => write(...args)),
    move: (...args: Parameters<typeof move>) => alone(() => move(...args)),
    remove: (...args: Parameters<typeof remove>) => alone(() => remove(...args)),
    replace: (...args: Parameters<typeof replace>) => alone(() => replace(...args)),
  });
}

async function open(
  name: string,
  relay: TestRelay,
  client: SyncClient,
  fill: (files: VaultFiles) => Promise<Agreed | undefined>,
  { disk = false, watch = true, placement }: DeviceOptions,
): Promise<Device> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lydie-relay-folder-")));
  scratch.push(dir);
  const folder = join(dir, name);
  if (disk) await mkdir(folder);
  const files = inTurn(disk ? nodeVaultFiles(folder) : memoryVaultFiles());
  const agreed = await fill(files);
  const errors: unknown[] = [];
  const onError = (error: unknown) => void errors.push(error);
  const vault = await openVault({
    folder,
    files,
    databasePath: join(dir, "workspace.sqlite"),
    watch: watch && { debounceMs: 5, renameWindowMs: 40 },
    extractWorker: null,
    onError,
  });
  const conflicts: FileConflict[] = [];
  vault.bridge.onConflict((conflict) => conflicts.push(conflict));
  const peer = new FolderPeer({
    vault,
    client,
    onError,
    ...(agreed ? { agreed } : {}),
    ...(placement ? { placement: placement(client) } : {}),
  });
  return {
    name,
    files,
    vault,
    client,
    peer,
    conflicts,
    errors,
    online: () => client.connect(relay.transport(name)),
    offline: () => client.disconnect(),
    async edit(path, change) {
      for (;;) {
        const seen = await files.stat(path);
        const text = await files.readText(path);
        if (!seen || text === null) return false;
        const next = change(text);
        if (next === null) return false;
        if (await files.replace!(path, next, seen)) return true;
      }
    },
    async folder() {
      const out: Record<string, string> = {};
      const walk = async (at: string): Promise<void> => {
        for (const entry of (await files.list(at)) ?? []) {
          const path = at ? `${at}/${entry.name}` : entry.name;
          // An interrupted write's leftovers are the bridge's to clean up.
          if (path === ".lydie" || entry.name.includes(".lydie-tmp-")) continue;
          if (entry.kind === "dir") await walk(path);
          else out[path] = (await files.readText(path)) ?? "";
        }
      };
      await walk("");
      return out;
    },
    async close() {
      await peer.stop();
      client.disconnect();
      await vault.close();
    },
  };
}

// The first device: a folder that becomes the workspace.
export async function publish(
  name: string,
  relay: TestRelay,
  initial: Record<string, string>,
  options: DeviceOptions = {},
): Promise<Device> {
  const client = new SyncClient({ note: fileNote });
  client.connect(relay.transport(name));
  const config = JSON.stringify({ version: 1, workspaceId: WORKSPACE_ID });
  const fill = async (files: VaultFiles) => {
    await files.write(".lydie/workspace.json", config);
    for (const [path, text] of Object.entries(initial)) {
      if (path.endsWith("/")) await files.mkdir(path.slice(0, -1));
      else await files.write(path, text);
    }
    return undefined;
  };
  return open(name, relay, client, fill, options);
}

// A device that joins: the workspace written into an empty folder.
export async function joinDevice(
  name: string,
  relay: TestRelay,
  options: DeviceOptions = {},
): Promise<Device> {
  const client = new SyncClient({ note: fileNote });
  client.connect(relay.transport(name));
  await client.whenIdle();
  const fill = (files: VaultFiles) => materialise({ client, files, workspaceId: WORKSPACE_ID });
  return open(name, relay, client, fill, options);
}

// Until every folder, peer and client has nothing left to do, several looks in a row.
export async function quiesce(
  relay: TestRelay,
  devices: readonly Device[],
  { timeout = 30_000, rescan = false }: { timeout?: number; rescan?: boolean } = {},
): Promise<void> {
  const deadline = Date.now() + timeout;
  let calm = 0;
  let head = relay.head;
  while (calm < 4) {
    if (Date.now() > deadline) {
      const state = devices.map(
        (d) => `${d.name}: ${d.client.state}, peer ${d.peer.settled ? "settled" : "running"}`,
      );
      throw new Error(`did not quiesce (${state.join("; ")})`);
    }
    if (rescan) for (const d of devices) await d.vault.bridge.rescan();
    for (const d of devices) await d.vault.bridge.idle();
    await sleep(5);
    const still = head === relay.head && devices.every((d) => d.peer.settled && d.client.idle);
    head = relay.head;
    calm = still ? calm + 1 : 0;
  }
}
