// The phone's core against a running hosted core, with real sync. Skipped when none is running.
// `bun run test:live`; LYDIE_API_URL is another address than http://localhost:4100, which must be
// this computer or the local network, with its development routes on.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { readdirSync } from "node:fs";

import type { Document } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { Session, WorkspaceSummary } from "@lydie/sync";

import { assembleCore } from "../src/core-host.ts";
import type { Core } from "../src/core-host.ts";
import { signOut } from "../src/hosted-workspace.ts";
import { createPage, renamePage, searchPages } from "../src/pages.ts";
import { isLocalAddress, signInFailure, signInWithGoogle } from "../src/session.ts";
import { createPhone } from "./phone.ts";
import type { Phone } from "./phone.ts";
import { until } from "./until.ts";

const API = process.env.LYDIE_API_URL ?? "http://localhost:4100";
if (!isLocalAddress(API)) throw new Error(`${API} is not a local address`);

// Made by the hosted core's demo seed.
const MAYA = { email: "maya@example.com", password: "password1234" };

const up = await fetch(`${API}/health`, { signal: AbortSignal.timeout(2000) }).then(
  (response) => response.ok,
  () => false,
);
if (!up) throw new Error(`No hosted core at ${API}: start it first`);

const phones: Phone[] = [];
const newPhone = () => {
  const phone = createPhone(API);
  phones.push(phone);
  return phone;
};
afterEach(async () => {
  for (const phone of phones.splice(0)) await phone.dispose();
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    redirect: "manual",
  });

async function newUser(name: string) {
  const email = `${name}-${Date.now().toString(36)}@test.lydie.dev`;
  expect((await post("/dev/users", { email, password: "password1234" })).status).toBe(201);
  return { email, password: "password1234" };
}

// RFC 6238: SHA-1, six digits, thirty seconds.
function totp(uri: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const secret = new URL(uri).searchParams.get("secret")!.replace(/=+$/, "");
  const bits = [...secret].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => Number.parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const value = mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

const rejection = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: unknown) => error,
  );

describe("the account", () => {
  beforeAll(async () => {
    await post("/dev/rate-limits/reset", {});
  });

  test("a wrong password signs nobody in; the right one lasts across launches until sign-out", async () => {
    const phone = newPhone();
    const user = await newUser("restore");
    const session = phone.launch();
    const wrong = await rejection(session.signIn({ ...user, password: "not the password" }));
    expect(signInFailure(wrong)).toEqual({
      kind: "refused",
      message: "That email and password do not match.",
    });
    expect(phone.keychain.size).toBe(0);

    await session.signIn(user);
    const next = phone.launch();
    expect((await next.restore()).status).toBe("signed-in");
    expect(next.user()?.email).toBe(user.email);

    await next.signOut();
    expect(phone.keychain.size).toBe(0);
    // The token itself is dead, not only forgotten: the first launch's session finds out.
    expect((await session.check()).status).toBe("expired");
    await session.signIn(user);
    expect(session.state.get().status).toBe("signed-in");
  });

  test("two-step verification asks for a code, refuses a wrong one and takes the right one", async () => {
    const user = await newUser("two-step");
    const owner = newPhone().launch();
    await owner.signIn(user);
    const { uri, backupCodes } = await owner.twoFactor.enable(user.password);
    await owner.twoFactor.confirm(totp(uri));

    const session = newPhone().launch();
    expect(signInFailure(await rejection(session.signIn(user)))).toEqual({ kind: "code-required" });
    const wrong = await rejection(session.verifySignIn({ code: "wrong-code", method: "backup" }));
    expect(signInFailure(wrong)).toEqual({
      kind: "refused",
      message: "That backup code is not right, or was used already.",
    });
    await session.signIn(user).catch(() => {});
    await session.verifySignIn({ code: totp(uri), method: "app" });
    expect((await session.check()).status).toBe("signed-in");

    const second = newPhone().launch();
    await second.signIn(user).catch(() => {});
    await second.verifySignIn({ code: backupCodes[0]!, method: "backup" });
    expect((await second.check()).status).toBe("signed-in");
  });

  // Google itself is not here: the browser arrives at the server's last step already signed in, as
  // Google's callback leaves it.
  test("a browser sign-in's callback becomes this phone's session, once", async () => {
    const user = await newUser("google");
    const phone = newPhone();
    const session = phone.launch();
    let callback = "";
    const browser = async (url: string) => {
      const returnTo = new URL(url).searchParams.get("return_to")!;
      const signedIn = await post("/auth/sign-in/email", user, { origin: "lydie://" });
      const cookie = signedIn.headers.getSetCookie().map((line) => line.split(";")[0]);
      const finished = await fetch(
        `${API}/v1/auth/social/finish?return_to=${encodeURIComponent(returnTo)}`,
        { redirect: "manual", headers: { cookie: cookie.join("; ") } },
      );
      callback = finished.headers.get("location")!;
      return { type: "success", url: callback };
    };
    const signedIn = await signInWithGoogle(session, phone.kv, browser);
    expect(signedIn?.email).toBe(user.email);
    expect((await session.check()).status).toBe("signed-in");

    const otherPhone = newPhone();
    const other = otherPhone.launch();
    const replayed = await rejection(
      signInWithGoogle(other, otherPhone.kv, async () => ({ type: "success", url: callback })),
    );
    expect(replayed).toMatchObject({ code: "mismatch" });
    const token = new URL(callback).searchParams.get("login")!;
    expect(await rejection(other.signInWithToken(token))).not.toBeNull();
    expect(other.state.get().status).toBe("signed-out");
  });

  test("a server without Google says so in the callback", async () => {
    const phone = newPhone();
    const session = phone.launch();
    const failed = await rejection(
      signInWithGoogle(session, phone.kv, async (url) => {
        const response = await fetch(url, { redirect: "manual" });
        return { type: "success", url: response.headers.get("location") };
      }),
    );
    // With a Google client the server would send the browser to Google instead.
    expect(["unavailable", "unexpected_return"]).toContain((failed as { code: string }).code);
  });
});

describe("a hosted workspace", () => {
  let session: Session;
  let phone: Phone;
  let workspace: WorkspaceSummary;

  const open = async (as = session) => {
    const hosted = await phone.openWorkspace(as, workspace.id);
    const core = await assembleCore(hosted, hosted);
    await hosted.start();
    return { hosted, core };
  };
  const signIn = async () => {
    await post("/dev/rate-limits/reset", {});
    phone = newPhone();
    session = phone.launch();
    await session.signIn(MAYA);
    const workspaces = await session.workspaces();
    workspace = workspaces.findLast((found) => found.name === "Maya's studio")!;
  };
  const synced = (core: Core) =>
    until(() => {
      const status = core.hosted!.status.get();
      return status.state === "synced" && !status.awaitingFirstSync;
    }, "the first sync");
  const onServer = (id: string) =>
    session.api.get<{ document: Document }>(`/v1/documents/${id}`).then(
      ({ document }) => document,
      () => null,
    );
  const onPhone = async (core: Core, id: string) =>
    (await core.store.query(queries.getDoc(id)))[0]?.document ?? null;
  const remove = (id: string) =>
    session.api.request("DELETE", `/v1/documents/${id}`).catch(() => {});

  test("the demo workspace's tree syncs down, and text only the server has is found", async () => {
    await signIn();
    const { core } = await open();
    await synced(core);
    const { entries } = await session.api.get<{
      entries: { id: string; parentId: string | null }[];
    }>(`/v1/workspaces/${workspace.id}/children`);
    expect(entries.length).toBeGreaterThan(0);
    await until(() => !core.tree.getSnapshot().isLoading, "the tree");
    const rows = core.tree.getSnapshot().rows.map((row) => row.id);
    expect(rows.toSorted()).toEqual(entries.map((entry) => entry.id).toSorted());

    // A word from a page's text, taken from the server: this phone has no bodies.
    const { entries: all } = await session.api.get<{ entries: Document[] }>(
      `/v1/workspaces/${workspace.id}/tree`,
    );
    let found: { id: string; word: string } | null = null;
    for (const entry of all.slice(0, 20)) {
      const { body } = await session.api.get<{ body: { markdown: string } | null }>(
        `/v1/documents/${entry.id}?includeBody=true`,
      );
      const word = body?.markdown.match(/\b[a-z]{9,}\b/)?.[0];
      if (word && !(await core.store.search(workspace.id, word)).some((hit) => hit.id === entry.id))
        found = { id: entry.id, word };
      if (found) break;
    }
    const answers: string[][] = [];
    await searchPages(core, found!.word, (hits) => answers.push(hits.map((hit) => hit.id)));
    expect(answers[0]).not.toContain(found!.id);
    expect(answers.at(-1)).toContain(found!.id);
    await core.close();
  });

  test("a page made on the phone is private, and renames travel both ways", async () => {
    await signIn();
    const { core } = await open();
    await synced(core);
    const { id, created } = createPage(core);
    await created;
    try {
      await until(() => onServer(id), "the page on the server");
      // The owner is the server's word: the phone's own row does not say.
      const access = await until(async () => {
        const [row] = await core.store.query(queries.myAccess(id));
        return row?.level ? row : null;
      }, "access to the page");
      expect(access).toMatchObject({ privateOwnerId: session.user()!.id, teamspaceId: null });

      await renamePage(core, id, "Named on the phone");
      await until(
        async () => (await onServer(id))?.title === "Named on the phone",
        "the phone's title on the server",
      );
      await session.api.post(`/v1/documents/${id}/rename`, { title: "Named elsewhere" });
      await until(
        async () => (await onPhone(core, id))?.title === "Named elsewhere",
        "the server's title on the phone",
      );
    } finally {
      await remove(id);
      await core.close();
    }
  });

  test("what is changed while offline is kept across a restart and sent once online", async () => {
    await signIn();
    const first = await open();
    await synced(first.core);
    const pages = first.core.tree.getSnapshot().rows.length;
    await first.core.close();

    phone.online = false;
    const offline = phone.launch();
    expect((await offline.restore()).status).toBe("signed-in");
    const second = await open(offline);
    await until(() => second.core.tree.getSnapshot().rows.length === pages, "the pages, offline");
    const { id, created } = createPage(second.core);
    await created;
    await renamePage(second.core, id, "Written on a train");
    await until(() => second.hosted.status.get().state === "offline", "the offline status");
    expect(second.hosted.status.get().pendingOperations).toBe(2);
    await second.core.close();

    const third = await open(offline);
    try {
      phone.online = true;
      third.hosted.resume();
      await until(
        async () => (await onServer(id))?.title === "Written on a train",
        "the offline page on the server",
      );
      await until(() => third.hosted.status.get().pendingOperations === 0, "an empty queue");
      expect(third.hosted.rejected.get()).toEqual([]);
    } finally {
      await remove(id);
      await third.core.close();
    }
  });

  test("a session ended elsewhere stops sync and keeps changes until the next sign-in", async () => {
    await signIn();
    const { core, hosted } = await open();
    await synced(core);
    const ended = session.token()!;
    await post("/auth/sign-out", {}, { authorization: `Bearer ${ended}`, origin: "lydie://" });
    const { id, created } = createPage(core);
    await created;
    try {
      await until(() => {
        const { state, pendingOperations } = hosted.status.get();
        return state === "auth-expired" && pendingOperations === 1;
      }, "the expired session with the change waiting");
      await session.signIn(MAYA);
      await until(() => onServer(id), "the kept page on the server");
      expect(hosted.needsReopen.get()).toBe(false);
    } finally {
      await remove(id);
      await core.close();
    }
  });

  test("signing out leaves no database and no token on the phone", async () => {
    await signIn();
    const { core, hosted } = await open();
    await synced(core);
    const token = session.token()!;
    expect(readdirSync(phone.dir)).not.toEqual([]);
    await signOut({
      session,
      kv: phone.kv,
      copies: phone.copies,
      open: hosted,
      leave: () => core.close(),
    });
    expect(readdirSync(phone.dir)).toEqual([]);
    expect([...phone.keychain.values()].join()).not.toContain(token);
    expect((await phone.launch().restore()).status).toBe("signed-out");
  });
});
