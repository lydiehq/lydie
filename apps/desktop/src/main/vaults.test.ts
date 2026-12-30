import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { backendService } from "@lydie/app/backend";
import { openVault, vaultService } from "@lydie/bridge-fs";
import type { Vault, VaultStatus } from "@lydie/bridge-fs";

import { ServiceRegistry } from "./services.ts";
import { until } from "./test-wait.ts";
import { registerVaultServices, VaultManager } from "./vaults.ts";

const dirs: string[] = [];
let manager: VaultManager | null = null;

afterEach(async () => {
  await manager?.closeAll();
  manager = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  // Native, as the app resolves folders: on Windows it expands 8.3 names (RUNNER~1) in the temp path.
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "lydie-vaults-")));
  dirs.push(base);
  const folder = join(base, "vault");
  mkdirSync(folder);
  writeFileSync(join(folder, "Note.md"), "hello\n");
  const dataDir = join(base, "user-data");
  manager = new VaultManager({ dataDir });
  return { folder, dataDir, manager };
}

test("one vault per folder, shared by windows, closed with the last one", async () => {
  const { folder, dataDir, manager } = setup();
  const a = await manager.acquire(folder, "window-a");
  const b = await manager.acquire(folder, "window-b");
  expect(a).toBe(b);
  // The database is in userData, not in the folder.
  expect(readdirSync(join(dataDir, "workspaces")).some((n) => n.endsWith(".sqlite"))).toBe(true);
  expect(readdirSync(folder).sort()).toEqual([".lydie", "Note.md"]);
  await manager.release("window-a");
  expect(manager.open()).toEqual([folder]);
  await manager.release("window-b");
  expect(manager.open()).toEqual([]);
  expect(a.vault.status().state).toBe("closed");
});

test("a folder is closed, its last writes done, also when an agent on it does not stop", async () => {
  const { folder, dataDir } = setup();
  const errors: unknown[] = [];
  manager = new VaultManager({
    dataDir,
    onClose: () => Promise.reject(new Error("The agent does not answer")),
    onError: (error) => errors.push(error),
  });
  const { vault } = await manager.acquire(folder, "w1");
  await manager.release("w1");
  expect(vault.status().state).toBe("closed");
  expect(errors).toMatchObject([{ message: "The agent does not answer" }]);
});

test("a folder is closed also when an agent on it never answers", async () => {
  const { folder, dataDir } = setup();
  const errors: unknown[] = [];
  manager = new VaultManager({
    dataDir,
    agentCloseMs: 20,
    onClose: () => new Promise(() => {}),
    onError: (error) => errors.push(error),
  });
  const { vault } = await manager.acquire(folder, "w1");
  await manager.release("w1");
  expect(vault.status().state).toBe("closed");
  expect(errors).toMatchObject([{ message: "Stopping an agent took more than 0.02 s" }]);
});

test("a folder that opened halfway is closed again, and opens the next time", async () => {
  const { folder, dataDir } = setup();
  const opened: Vault[] = [];
  let isBroken = true;
  manager = new VaultManager({
    dataDir,
    open: async (options) => {
      const vault = await openVault(options);
      opened.push(vault);
      return vault;
    },
    mcp: () => {
      if (isBroken) throw new Error("Chunk missing");
      return Promise.resolve(null as never);
    },
  });
  const failure = await manager.acquire(folder, "w1").catch((error: Error) => error.message);
  expect(failure).toBe("Chunk missing");
  expect(opened.map((vault) => vault.status().state)).toEqual(["closed"]);
  isBroken = false;
  await manager.acquire(folder, "w1");
  expect(opened[1]!.status().state).not.toBe("closed");
});

test("services are routed to the calling window's vault", async () => {
  const { folder, manager } = setup();
  const services = new ServiceRegistry();
  registerVaultServices(services, async (caller) => manager.acquire(folder, caller.windowId));
  const caller = { windowId: "w1" };
  const info = (await services.request(backendService.name, "info", null, caller)) as {
    workspaceId: string;
  };
  const created = (await services.request(
    backendService.name,
    "execute",
    {
      id: "doc.create",
      input: { workspaceId: info.workspaceId, title: "From IPC", markdown: "x\n" },
    },
    caller,
  )) as { ok: boolean };
  expect(created.ok).toBe(true);
  expect(readFileSync(join(folder, "From IPC.md"), "utf8")).toContain("x\n");

  const statuses: VaultStatus[] = [];
  const off = services.subscribe(
    vaultService.name,
    "status",
    null,
    (s) => statuses.push(s as VaultStatus),
    caller,
  );
  await until(() => statuses.length > 0);
  off();
  expect(statuses[0]).toMatchObject({ state: "ready", folder });
  expect(existsSync(join(folder, ".lydie/workspace.json"))).toBe(true);
});

test("document sessions keep their ordering fields through validation (LYD-254)", async () => {
  const { folder, manager } = setup();
  writeFileSync(join(folder, "Note.md"), "Alpha.\n");
  const services = new ServiceRegistry();
  registerVaultServices(services, async (caller) => manager.acquire(folder, caller.windowId));
  const caller = { windowId: "w1" };
  const { vault } = await manager.acquire(folder, "w1");
  const id = (await vault.store.listTree(vault.workspaceId))[0]!.id;
  const request = (method: string, input: unknown) =>
    services.request(vaultService.name, method, input, caller) as Promise<Record<string, unknown>>;
  const { session } = (await request("openDocument", { id })) as { session: string };
  writeFileSync(join(folder, "Note.md"), "Alpha, changed.\n");
  await request("rescan", { paths: ["Note.md"] });
  // version 0 is older than the steps just sent: the save is refused, not applied.
  const doc = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Alpha." }] }],
  };
  expect(await request("saveDocument", { session, doc, seq: 1, version: 0 })).toMatchObject({
    stale: true,
  });
  await request("closeDocument", { session });
});

test("quitting waits for a vault whose last window just closed", async () => {
  const { folder, manager } = setup();
  const host = await manager.acquire(folder, "only-window");
  void manager.release("only-window");
  // The slot is gone at once, the close is still running: still busy.
  expect(manager.open()).toEqual([]);
  expect(manager.busy()).toBe(true);
  await manager.closeAll();
  expect(manager.busy()).toBe(false);
  expect(host.vault.status().state).toBe("closed");
});

test("folder settings: read, change and stream through the vault service (LYD-265)", async () => {
  const { folder, manager } = setup();
  const services = new ServiceRegistry();
  registerVaultServices(services, async (caller) => manager.acquire(folder, caller.windowId));
  const caller = { windowId: "w1" };
  const request = (method: string, input: unknown) =>
    services.request(vaultService.name, method, input, caller) as Promise<Record<string, unknown>>;
  const seen: unknown[] = [];
  const off = services.subscribe(vaultService.name, "settings", null, (s) => seen.push(s), caller);
  expect(await request("settings", null)).toMatchObject({ attachmentsFolder: "attachments" });
  expect(await request("setSettings", { newNoteFolder: "Inbox" })).toMatchObject({
    newNoteFolder: "Inbox",
  });
  expect(readFileSync(join(folder, ".lydie/workspace.json"), "utf8")).toContain("Inbox");
  // Unknown fields and wrong shapes stop at the validator; bad paths at the bridge.
  await expect(request("setSettings", { theme: "dark" })).rejects.toThrow();
  await expect(request("setSettings", { linkFormat: "wikilink" })).rejects.toThrow();
  expect(await request("setSettings", { linkFormat: "markdown" })).toMatchObject({
    linkFormat: "markdown",
  });
  await expect(request("setSettings", { newNoteFolder: "../out" })).rejects.toThrow(
    /newNoteFolder/,
  );
  await until(() => seen.length >= 2);
  off();
});

test("a window is served once the database is open; its writes wait for the index", async () => {
  const { folder, dataDir } = setup();
  // Indexing that only finishes when the test says so.
  let finishIndex = () => {};
  const indexing = new Promise<void>((resolve) => (finishIndex = resolve));
  manager = new VaultManager({
    dataDir,
    open: async (options) => {
      const vault = await openVault(options);
      const indexed = vault.indexed.then(() => indexing);
      return new Proxy(vault, {
        get: (target, key) => {
          if (key === "indexed") return indexed;
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as Vault;
    },
  });
  const services = new ServiceRegistry();
  registerVaultServices(services, async (caller) =>
    manager!.acquireServing(folder, caller.windowId),
  );
  const caller = { windowId: "w1" };
  const info = (await services.request(backendService.name, "info", null, caller)) as {
    workspaceId: string;
  };
  let created = false;
  const creating = services
    .request(
      backendService.name,
      "execute",
      { id: "doc.create", input: { workspaceId: info.workspaceId, title: "Later" } },
      caller,
    )
    .then(() => (created = true));
  // Proves the write waits for the index; nothing to wait for.
  await Bun.sleep(50);
  expect(created).toBe(false);
  // Reads are answered meanwhile.
  expect(await services.request(backendService.name, "info", null, caller)).toMatchObject({
    workspaceId: info.workspaceId,
  });
  finishIndex();
  await creating;
  expect(created).toBe(true);
});

// A vault whose index ends as the test says: `failIndex` rejects `indexed` with this status state.
function controlledIndex(dataDir: string) {
  const indexing = Promise.withResolvers<void>();
  indexing.promise.catch(() => {});
  let state: "error" | "ready" | null = null;
  const manager = new VaultManager({
    dataDir,
    open: async (options) => {
      const vault = await openVault(options);
      const indexed = vault.indexed.then(() => indexing.promise);
      indexed.catch(() => {});
      return new Proxy(vault, {
        get: (target, key) => {
          if (key === "indexed") return indexed;
          if (key === "status") return () => ({ ...target.status(), ...(state ? { state } : {}) });
          const value = Reflect.get(target, key, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as Vault;
    },
  });
  return {
    manager,
    failIndex(as: "error" | "ready") {
      state = as;
      indexing.reject(new Error("disk gone"));
    },
  };
}

test("a folder whose index failed refuses writes instead of comparing with half of it", async () => {
  const { folder, dataDir } = setup();
  const controlled = controlledIndex(dataDir);
  manager = controlled.manager;
  const services = new ServiceRegistry();
  registerVaultServices(services, async (caller) =>
    manager!.acquireServing(folder, caller.windowId),
  );
  const caller = { windowId: "w1" };
  const info = (await services.request(backendService.name, "info", null, caller)) as {
    workspaceId: string;
  };
  const creating = services.request(
    backendService.name,
    "execute",
    { id: "doc.create", input: { workspaceId: info.workspaceId, title: "Note" } },
    caller,
  );
  controlled.failIndex("error");
  await expect(creating).rejects.toThrow(/could not be read/);
  await expect(manager.acquire(folder, "w1")).rejects.toThrow(/could not be read/);
  expect(readdirSync(folder).sort()).toEqual([".lydie", "Note.md"]);
});

test("a folder that was indexed but cannot be watched still takes writes", async () => {
  const { folder, dataDir } = setup();
  const controlled = controlledIndex(dataDir);
  manager = controlled.manager;
  controlled.failIndex("ready");
  const host = await manager.acquire(folder, "w1");
  expect(host.folder).toBe(folder);
});

test("a folder opened again while its vault closes gets a new vault after the close", async () => {
  const { folder, manager } = setup();
  const first = await manager.acquire(folder, "w1");
  const closing = manager.release("w1");
  const second = await manager.acquire(folder, "w2");
  await closing;
  expect(second).not.toBe(first);
  expect(first.vault.status().state).toBe("closed");
  expect(second.vault.status().state).toBe("ready");
});

test("no vault opens once the app is quitting", async () => {
  const { folder, manager } = setup();
  await manager.closeAll();
  await expect(manager.acquireServing(folder, "late-window")).rejects.toThrow(/quitting/);
  expect(manager.busy()).toBe(false);
});
