import { afterEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";

import { uuid } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";

import { assembleCore, createCoreHost } from "./core-host";
import type { Core } from "./core-host";
import { createPhone } from "./hosted-test-utils";
import type { Phone } from "./hosted-test-utils";
import { leaveForeground, removeOrphans, signOut, UnsentChangesError } from "./hosted-workspace";
import { openLocalWorkspace } from "./local-workspace";
import { createPage, saveBody } from "./pages";

// Nothing listens there: these tests are about what happens before anything is sent.
const NOWHERE = "http://127.0.0.1:9";
const workspaceId = uuid();

const phones: Phone[] = [];
afterEach(async () => {
  for (const phone of phones.splice(0)) await phone.dispose();
});

async function signedInOffline() {
  const phone = createPhone(NOWHERE);
  phones.push(phone);
  await phone.kv.set(
    `lydie.session:${NOWHERE}`,
    JSON.stringify({ token: "token", user: { id: "u1", email: "maya@example.com", name: "Maya" } }),
  );
  const session = phone.launch();
  await session.load();
  const hosted = await phone.openWorkspace(session, workspaceId);
  return { phone, session, hosted, core: await assembleCore(hosted, hosted) };
}

const refusal = (run: Promise<unknown>) =>
  run.then(
    () => "done",
    (error: Error) => error.message,
  );

test("no way of writing a body in a hosted workspace queues anything for the server", async () => {
  const { core, hosted } = await signedInOffline();
  const { id, created } = createPage(core);
  await created;
  const [creation, ...others] = await hosted.store.oplog.list();
  expect(others).toEqual([]);
  expect(creation).toMatchObject({ operation: "doc.create", input: { id, teamspaceId: null } });

  const { runtime } = hosted;
  const refused = "A hosted page's text is not written as Markdown here";
  expect(await refusal(saveBody(core, id, "text"))).toBe(refused);
  expect(await refusal(runtime.execute("doc.updateBody", { id, markdown: "text" }))).toBe(refused);
  expect(await refusal(runtime.execute("doc.update", { id, markdown: "text" }))).toBe(refused);
  expect(
    await refusal(
      runtime.execute("doc.create", { workspaceId, title: "With text", markdown: "text" }),
    ),
  ).toBe(refused);
  expect((await hosted.store.oplog.list()).map((entry) => entry.id)).toEqual([creation!.id]);
  await core.close();
});

test("signing out keeps everything while changes are unsent, until they are given up", async () => {
  const { phone, session, hosted, core } = await signedInOffline();
  await createPage(core).created;
  const options = {
    session,
    kv: phone.kv,
    copies: phone.copies,
    open: hosted,
    leave: () => core.close(),
  };

  const kept = await signOut(options).catch((error: unknown) => error);
  expect(kept).toBeInstanceOf(UnsentChangesError);
  expect(session.state.get().status).toBe("signed-in");
  expect(await hosted.store.oplog.isEmpty()).toBe(false);

  await signOut({ ...options, discard: true });
  expect(session.state.get().status).toBe("signed-out");
  expect(readdirSync(phone.dir)).toEqual([]);
  expect((await phone.launch().load()).status).toBe("signed-out");
});

test("a database that came with a restored backup goes when nobody is signed in, unless it has unsent changes", async () => {
  const { phone, session, core } = await signedInOffline();
  await createPage(core).created;
  await core.close();
  await (await phone.copies.open("u2")).close();
  const { copies } = phone;
  await removeOrphans({ session, copies });
  expect((await copies.list()).toSorted()).toEqual(["u1", "u2"]);

  phone.keychain.clear();
  const restored = phone.launch();
  await restored.load();
  await removeOrphans({ session: restored, copies });
  expect(await copies.list()).toEqual(["u1"]);
});

test("leaving the foreground stores what was typed before the files are marked, whatever the marking does", async () => {
  const log: string[] = [];
  const hosted = {
    async pause() {
      log.push("pause");
      await new Promise((resolve) => setTimeout(resolve, 5));
      log.push("stored");
    },
  };
  const left = leaveForeground(hosted, () => {
    log.push("mark");
    throw new Error("no such file");
  });
  expect(await refusal(left)).toBe("no such file");
  expect(log).toEqual(["pause", "stored", "mark"]);
});

test("moving between workspaces closes the one left before the next opens, and the last asked for wins", async () => {
  const phone = createPhone(NOWHERE);
  phones.push(phone);
  const log: string[] = [];
  const host = createCoreHost(async (scope): Promise<Core> => {
    const name = scope.workspaceId ?? "local";
    log.push(`open ${name}`);
    const store = await openNodeStore({ path: `${phone.dir}/${name}.sqlite` });
    const core = await assembleCore(await openLocalWorkspace(store), null);
    return {
      ...core,
      async close() {
        await core.close();
        log.push(`close ${name}`);
      },
    };
  });
  await host.open({ kind: "local", workspaceId: "a" });
  await Promise.all([
    host.open({ kind: "local", workspaceId: "b" }),
    host.open({ kind: "local", workspaceId: "c" }),
  ]);
  expect(log).toEqual(["open a", "close a", "open c"]);
  const state = host.getSnapshot();
  expect(state.kind).toBe("open");
  if (state.kind === "open") await state.core.close();
});
