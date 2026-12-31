import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { nodeVaultFiles, openVault } from "@lydie/bridge-fs";
import type { FileConflict, Vault, VaultFiles } from "@lydie/bridge-fs";
import { memoryVaultFiles } from "@lydie/bridge-fs/memory";
import { fileNote, memoryStorage, SyncClient } from "@lydie/relay";
import type { Placement, SyncStorage } from "@lydie/relay";
import type { TestRelay } from "@lydie/relay/testing";

import { FolderPeer, materialise, memoryPeerStorage } from "../src/index.ts";
import type { Agreed, PeerStorage } from "../src/index.ts";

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
  // The app ends and starts again on the same folder, database and storage. `killed`: what was still
  // to be stored is lost.
  stop(how?: { killed?: boolean }): Promise<void>;
  start(): Promise<void>;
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

// What a device keeps on its disk.
type Kept = {
  name: string;
  relay: TestRelay;
  dir: string;
  files: VaultFiles;
  pages: SyncStorage;
  agreed: PeerStorage;
  options: DeviceOptions;
};

type Life = Pick<Device, "vault" | "client" | "peer"> & { end(): void };

// What a process that is gone was still to store never lands.
function whileAlive<T extends { save(change: never): Promise<void> }>(
  storage: T,
  isAlive: () => boolean,
): T {
  const save = storage.save.bind(storage) as (change: unknown) => Promise<void>;
  return {
    ...storage,
    save: (change: unknown) => (isAlive() ? save(change) : new Promise<void>(() => {})),
  };
}

function keep(name: string, relay: TestRelay, options: DeviceOptions): Kept {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lydie-relay-folder-")));
  scratch.push(dir);
  const folder = join(dir, name);
  if (options.disk) mkdirSync(folder);
  const files = inTurn(options.disk ? nodeVaultFiles(folder) : memoryVaultFiles());
  const [pages, agreed] = [memoryStorage(), memoryPeerStorage()];
  return { name, relay, dir, files, pages, agreed, options };
}

async function openClient(kept: Kept, isAlive: () => boolean): Promise<SyncClient> {
  return SyncClient.open(whileAlive(kept.pages, isAlive), { note: fileNote });
}

async function start(
  kept: Kept,
  told: Pick<Device, "conflicts" | "errors">,
  life: { isAlive: boolean },
  client: SyncClient,
  agreed?: Agreed,
): Promise<Life> {
  const { watch = true, placement } = kept.options;
  const onError = (error: unknown) => void told.errors.push(error);
  const vault = await openVault({
    folder: join(kept.dir, kept.name),
    files: kept.files,
    databasePath: join(kept.dir, "workspace.sqlite"),
    watch: watch && { debounceMs: 5, renameWindowMs: 40 },
    extractWorker: null,
    onError,
  });
  vault.bridge.onConflict((conflict) => told.conflicts.push(conflict));
  const peer = new FolderPeer({
    vault,
    client,
    storage: whileAlive(kept.agreed, () => life.isAlive),
    onError,
    ...(agreed ? { agreed } : {}),
    ...(placement ? { placement: placement(client) } : {}),
  });
  return { vault, client, peer, end: () => void (life.isAlive = false) };
}

async function open(
  kept: Kept,
  fill: (client: SyncClient) => Promise<Agreed | undefined>,
): Promise<Device> {
  const { name, relay, files } = kept;
  const told = { conflicts: [] as FileConflict[], errors: [] as unknown[] };
  const life = { isAlive: true };
  const client = await openClient(kept, () => life.isAlive);
  client.connect(relay.transport(name));
  const agreed = await fill(client);
  let current = await start(kept, told, life, client, agreed);
  const device: Device = {
    name,
    files,
    ...told,
    vault: current.vault,
    client: current.client,
    peer: current.peer,
    online: () => device.client.connect(relay.transport(name)),
    offline: () => device.client.disconnect(),
    async stop({ killed = false } = {}) {
      if (killed) current.end();
      device.client.disconnect();
      // One that was killed has stopped storing; this only ends what it was doing.
      if (killed) void device.peer.stop().catch(() => {});
      else await device.peer.stop();
      if (!killed) await device.client.save();
      current.end();
      await device.vault.close();
    },
    async start() {
      const next = { isAlive: true };
      current = await start(kept, told, next, await openClient(kept, () => next.isAlive));
      Object.assign(device, { vault: current.vault, client: current.client, peer: current.peer });
    },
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
    close: () => device.stop(),
  };
  return device;
}

// The first device: a folder that becomes the workspace.
export async function publish(
  name: string,
  relay: TestRelay,
  initial: Record<string, string>,
  options: DeviceOptions = {},
): Promise<Device> {
  const kept = keep(name, relay, options);
  const config = JSON.stringify({ version: 1, workspaceId: WORKSPACE_ID });
  await kept.files.write(".lydie/workspace.json", config);
  for (const [path, text] of Object.entries(initial)) {
    if (path.endsWith("/")) await kept.files.mkdir(path.slice(0, -1));
    else await kept.files.write(path, text);
  }
  return open(kept, async () => undefined);
}

// A device that joins: the workspace written into an empty folder.
export async function joinDevice(
  name: string,
  relay: TestRelay,
  options: DeviceOptions = {},
): Promise<Device> {
  const kept = keep(name, relay, options);
  return open(kept, async (client) => {
    await client.whenIdle();
    return materialise({ client, files: kept.files, workspaceId: WORKSPACE_ID });
  });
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
