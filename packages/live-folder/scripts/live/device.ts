// One computer with a live folder, as a process of its own, so that it can be killed like one. Started by
// world.ts, which talks to it over IPC.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { extractBody, nodeVaultFiles, openVault } from "@lydie/bridge-fs";
import { LYDIE_VERSION } from "@lydie/contract";
import { createRuntime } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";
import { createHostedBackendParts, createSession } from "@lydie/sync";

import { CloudPages, FolderPeer, materialise } from "../../src/index.ts";
import { PASSWORD } from "./core.ts";

export type DeviceConfig = {
  name: string;
  dir: string;
  api: string;
  email: string;
  workspaceId: string;
};
export type DeviceState = {
  idle: boolean;
  sync: string;
  pending: number;
  settled: boolean;
  rejected: number;
  error: string | null;
  // Requests without an answer yet, with how long they have taken.
  asking: string[];
};
export type ToDevice =
  { type: "online" } | { type: "offline" } | { type: "state" } | { type: "stop" };
export type FromDevice =
  | { type: "ready"; ms: Record<string, number> }
  | ({ type: "state" } & DeviceState)
  | { type: "done" }
  | { type: "conflict"; id: string; path: string }
  | { type: "asked"; count: number }
  | { type: "error"; message: string };

const config = JSON.parse(process.argv[2]!) as DeviceConfig;
const say = (message: FromDevice) => void process.send!(message);
const onError = (error: unknown) =>
  say({
    type: "error",
    message: error instanceof Error ? (error.stack ?? error.message) : String(error),
  });

const secretsPath = join(config.dir, "secrets.json");
const secrets = new Map<string, string>(
  existsSync(secretsPath)
    ? (JSON.parse(readFileSync(secretsPath, "utf8")) as [string, string][])
    : [],
);
const saveSecrets = () => {
  writeFileSync(secretsPath, JSON.stringify([...secrets]));
  chmodSync(secretsPath, 0o600);
};
let isOnline = true;
const asking = new Map<symbol, { url: string; from: number }>();
async function ask(input: string, init?: RequestInit): Promise<Response> {
  if (!isOnline) throw new TypeError("This device is offline");
  const key = Symbol(input);
  asking.set(key, { url: input, from: performance.now() });
  return fetch(input, init).finally(() => asking.delete(key));
}
const session = createSession({
  baseUrl: config.api,
  version: LYDIE_VERSION,
  client: "desktop/99.0.0",
  secrets: {
    get: async (key) => secrets.get(key) ?? null,
    set: async (key, value) => (secrets.set(key, value), saveSecrets()),
    delete: async (key) => (secrets.delete(key), saveSecrets()),
  },
  fetch: ask,
});
if ((await session.load()).status !== "signed-in") {
  await session.signIn({ email: config.email, password: PASSWORD });
}

const ms: Record<string, number> = {};
let from = performance.now();
const lap = (name: string) => {
  ms[name] = Math.round(performance.now() - from);
  from = performance.now();
};
const parts = await createHostedBackendParts({
  scope: { kind: "hosted", workspaceId: config.workspaceId },
  baseUrl: config.api,
  version: LYDIE_VERSION,
  secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
  session,
  openStore: ({ mode }) =>
    openNodeStore({ path: join(config.dir, `${config.name}-cloud.sqlite`), mode }),
  createRuntime: ({ store, actor }) =>
    createRuntime({ ...store.ports, actor, extract: extractBody }),
});
await parts.start();
const pages = await CloudPages.open({
  store: parts.store,
  api: session.api,
  workspaceId: config.workspaceId,
  runtime: { actor: { type: "user", id: parts.user.id }, extract: extractBody },
  onError,
});
lap("open");
const folder = join(config.dir, "folder");
if (!existsSync(join(folder, ".lydie"))) await pages.whenComplete();
lap("download");
mkdirSync(folder, { recursive: true });
await materialise({ pages, files: nodeVaultFiles(folder), workspaceId: config.workspaceId });
lap("materialise");
const vault = await openVault({
  folder,
  databasePath: join(config.dir, `${config.name}-folder.sqlite`),
  extractWorker: null,
  hasPeer: true,
  onError,
});
lap("index");
vault.bridge.onConflict((c) =>
  say({ type: "conflict", id: c.conflictId ?? "", path: c.conflictPath }),
);
const peer = new FolderPeer({
  vault,
  pages,
  onError,
  onManyDeleted: (ids) => say({ type: "asked", count: ids.length }),
});
await peer.settle();
lap("settle");
say({ type: "ready", ms });

process.on("message", (message: ToDevice) => {
  void (async () => {
    if (message.type === "offline") {
      isOnline = false;
      await parts.sync.stop();
      say({ type: "done" });
    } else if (message.type === "online") {
      isOnline = true;
      await parts.sync.start();
      say({ type: "done" });
    } else if (message.type === "state") {
      await vault.bridge.idle();
      const status = parts.sync.status.get();
      say({
        type: "state",
        idle: peer.settled && pages.idle && status.pendingOperations === 0,
        sync: status.state,
        pending: status.pendingOperations,
        settled: peer.settled,
        rejected: status.rejected,
        error: status.error,
        asking: [...asking.values()].map(
          ({ url, from: since }) => `${url} ${Math.round(performance.now() - since)} ms`,
        ),
      });
    } else {
      await peer.stop();
      await pages.close();
      await vault.close();
      await parts.close();
      say({ type: "done" });
      process.exit(0);
    }
  })().catch(onError);
});
