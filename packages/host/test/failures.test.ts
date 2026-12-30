// What fails under the core ends in an error a person sees, never in a wait or in another workspace.
import { afterEach, expect, test } from "bun:test";

import { uuid } from "@lydie/runtime";
import type { WindowScope } from "@lydie/sync";

import { createCoreHost } from "../src/core-host.ts";
import type { Core } from "../src/core-host.ts";
import { startingScope } from "../src/starting-scope.ts";
import { createPhone } from "./phone.ts";
import type { Phone } from "./phone.ts";

const phones: Phone[] = [];
afterEach(async () => {
  for (const phone of phones.splice(0)) await phone.dispose();
});

const NOWHERE = "http://127.0.0.1:9";
const LOCAL: WindowScope = { kind: "local", workspaceId: null };

async function start() {
  const phone = createPhone(NOWHERE);
  phone.online = false;
  phones.push(phone);
  const user = { id: "u1", email: "maya@example.com", name: "Maya" };
  await phone.kv.set(`lydie.session:${NOWHERE}`, JSON.stringify({ token: "token", user }));
  const hosted: WindowScope = { kind: "hosted", workspaceId: uuid() };
  await phone.scopes.set(hosted);
  const opened: WindowScope[] = [];
  const host = createCoreHost(async (scope) => {
    opened.push(scope);
    return { close: async () => {} } as Core;
  });
  const read = (settleInstall = async () => {}) =>
    startingScope({
      session: phone.launch(),
      kv: phone.kv,
      copies: phone.copies,
      scopes: phone.scopes,
      settleInstall,
      local: LOCAL,
    });
  return { phone, host, opened, hosted, read };
}

test("a locked keychain is a failure that can be tried again, not a sign-out", async () => {
  const { host, opened, hosted, read } = await start();
  let isLocked = true;
  const unlocked = async () => {
    if (isLocked) throw new Error("User interaction is not allowed.");
  };
  await host.open(() => read(unlocked));
  expect(host.getSnapshot()).toMatchObject({ kind: "failed", hosted: true });
  expect(opened).toEqual([]);
  isLocked = false;
  await host.open(() => read(unlocked));
  expect(host.getSnapshot().kind).toBe("open");
  expect(opened).toEqual([hosted]);
});

test("a session that cannot be read is a failure too", async () => {
  const { phone, host, opened, read } = await start();
  const { get } = phone.kv;
  phone.kv.get = () => Promise.reject(new Error("Keychain -25308"));
  await host.open(() => read());
  expect(host.getSnapshot()).toMatchObject({ kind: "failed", hosted: true });
  expect(opened).toEqual([]);
  phone.kv.get = get;
});

test("what a signed-out account left and cannot be removed does not keep the workspace shut", async () => {
  const { phone, host, opened, hosted, read } = await start();
  await phone.kv.set("lydie.session:http://127.0.0.1:9", "");
  phone.copies.list = () => Promise.reject(new Error("no such folder"));
  await host.open(() => read());
  expect(host.getSnapshot().kind).toBe("open");
  expect(opened).toEqual([LOCAL]);
  expect(opened).not.toContain(hosted);
});

test("a database that cannot be opened is a failure, and the next workspace still opens", async () => {
  const host = createCoreHost(async (scope) => {
    if (scope.kind === "hosted") throw new Error("database disk image is malformed");
    return { close: async () => {} } as Core;
  });
  await host.open({ kind: "hosted", workspaceId: "w" });
  expect(host.getSnapshot()).toMatchObject({ kind: "failed", hosted: true });
  await host.open(LOCAL);
  expect(host.getSnapshot().kind).toBe("open");
});
