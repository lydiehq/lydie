import { afterEach, expect, test } from "bun:test";

import { uuid } from "@lydie/runtime";
import { plainText } from "@lydie/sync/pages";

import { assembleCore, written } from "../src/core-host.ts";
import type { CoreState } from "../src/core-host.ts";
import { UnsentChangesError } from "../src/hosted-workspace.ts";
import { accountChanged, signOutHere } from "../src/leave-account.ts";
import { openText } from "../src/page-text.ts";
import { createPage, renamePage } from "../src/pages.ts";
import { createPassages } from "../src/passages.ts";
import { createPhone, NativeView } from "./phone.ts";
import type { Phone } from "./phone.ts";
import { until } from "./until.ts";

const phones: Phone[] = [];
afterEach(async () => {
  for (const phone of phones.splice(0)) await phone.dispose();
});

const NOWHERE = "http://127.0.0.1:9";

async function signedInOffline() {
  const phone = createPhone(NOWHERE);
  phone.online = false;
  phones.push(phone);
  const user = { id: "u1", email: "maya@example.com", name: "Maya" };
  await phone.kv.set(`lydie.session:${NOWHERE}`, JSON.stringify({ token: "token", user }));
  const session = phone.launch();
  await session.load();
  const hosted = await phone.openWorkspace(session, uuid());
  return { phone, session, hosted, core: await assembleCore(hosted, hosted) };
}

test("what was typed last is stored as its page slides away, is covered and is gone", async () => {
  const { hosted, core } = await signedInOffline();
  const { id, created } = createPage(core);
  await created;
  const stored = async () => plainText(await hosted.store.yjs.load(id));
  const { body, leaves } = openText(hosted, id);
  await until(() => body.status.get().kind === "ready", "the page");
  const view = new NativeView().bind(body);
  await until(() => view.view, "the view");
  // As from a view that is being removed: nothing it says by itself arrives.
  view.delivers = false;
  view.type("", "one");
  await leaves("slides");
  expect(await stored()).toBe("one");
  view.type("one", " two");
  await leaves("covered");
  expect(await stored()).toBe("one two");
  view.type("one two", " three");
  await Promise.all([leaves("removed"), leaves("covered")]);
  expect(await stored()).toBe("one two three");
  expect(view.calls.at(-1)).toBe("close");
  await core.close();
});

test("signing out turns notifications off while the session lasts, and drafts of comments go", async () => {
  const { phone, session, hosted, core } = await signedInOffline();
  const steps: string[] = [];
  const passages = createPassages();
  const draft = { quote: "secret", prefix: "", suffix: "" };
  passages.of("page").set({ draft: draft as never });
  const openSheet = passages.of("page");
  let state: CoreState = { kind: "open", core };
  const signOut = (options?: { discard: boolean }) =>
    signOutHere(
      {
        session,
        kv: phone.kv,
        copies: phone.copies,
        coreHost: { getSnapshot: () => state },
        async openLocal() {
          steps.push("local");
          state = { kind: "opening" };
          await core.close();
        },
        push: {
          async turnOff() {
            steps.push(`push off, ${session.state.get().status}`);
          },
        },
        passages,
        forgetNetwork: () => void steps.push("network"),
      },
      options,
    );
  await createPage(core).created;
  expect(hosted.status.get().state).not.toBe("synced");
  const refusal = await signOut().then(
    () => null,
    (error: unknown) => error,
  );
  expect(refusal).toBeInstanceOf(UnsentChangesError);
  expect(steps).toEqual([]);
  expect(passages.of("page").getSnapshot().draft).not.toBeNull();

  await signOut({ discard: true });
  expect(steps).toEqual(["push off, signed-in", "local", "network"]);
  expect(passages.of("page").getSnapshot().draft).toBeNull();
  // A sheet closes after that, and leaves what was typed in it.
  openSheet.set({ typed: { "": "secret" } });
  expect(passages.of("page").getSnapshot().typed).toBeUndefined();
  expect(session.state.get().status).toBe("signed-out");
});

test("signing in as someone else takes the images of the account before off the phone", async () => {
  const { phone, session, core } = await signedInOffline();
  const steps: string[] = [];
  const account = {
    session,
    kv: phone.kv,
    copies: phone.copies,
    async openLocal() {
      steps.push("local");
      await core.close();
    },
    forgetNetwork: () => void steps.push("network"),
  };
  await accountChanged(account, "u1");
  expect(steps).toEqual([]);
  await accountChanged(account, "u0");
  expect(steps).toEqual(["local", "network"]);
});

test("a title still on its way to the database is stored before the app may be suspended", async () => {
  const { core } = await signedInOffline();
  const { id, created } = createPage(core);
  await created;
  // Another write, sync's say, has the database.
  let letGo = () => {};
  const held = core.store.db.writeLock(() => new Promise<void>((done) => (letGo = done)));
  let isStored = false;
  void renamePage(core, id, "The last letters").then(() => (isStored = true));
  let isWritten = false;
  const waited = written(core.store).then(() => (isWritten = true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(isWritten).toBe(false);
  letGo();
  await Promise.all([held, waited]);
  expect(isStored).toBe(true);
  await core.close();
});
