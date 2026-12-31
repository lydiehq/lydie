import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore } from "@lydie/store/node";
import { hostedDatabaseName } from "@lydie/sync";

import { asDesktopApp, createFileKv, HostedManager, nodeFetch } from "./hosted.ts";
import type { HostedManagerOptions } from "./hosted.ts";
import { listenForReturn } from "./sign-in-return.ts";
import { until } from "./test-wait.ts";

const dirs: string[] = [];
const kvs: ReturnType<typeof createFileKv>[] = [];
afterEach(async () => {
  for (const kv of kvs.splice(0)) await kv.flush();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fileKv(file: string) {
  const kv = createFileKv(file);
  kvs.push(kv);
  return kv;
}

function memorySecrets(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => void values.set(key, value),
    delete: async (key: string) => void values.delete(key),
  };
}

const API = "http://api.test";
const user = { id: "u1", email: "u@example.com", name: "U", image: null, twoFactorEnabled: false };

// A core that knows the stored session (or is unreachable).
async function manager(options: {
  signedIn: boolean;
  preferred?: string;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  dir?: string;
}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "lydie-hosted-"));
  dirs.push(dir);
  const kv = fileKv(join(dir, "account.json"));
  if (options.preferred) await kv.set("lydie.scope", options.preferred);
  const secrets = memorySecrets(
    options.signedIn ? { [`lydie.session:${API}`]: JSON.stringify({ token: "t", user }) } : {},
  );
  return new HostedManager({
    dataDir: options.dir ?? dir,
    apiUrl: API,
    secrets,
    kv,
    fetch: options.fetch ?? (async () => Response.json({ user })),
  });
}

// A core that never answers, until `answer` is called.
function stalledCore() {
  let answer: (response: Response) => void = () => {};
  const reply = new Promise<Response>((resolve) => (answer = resolve));
  return { fetch: () => reply, answer: (response: Response) => answer(response) };
}

describe("desktop window scopes", () => {
  test("a window without a folder opens the remembered hosted workspace when signed in", async () => {
    const m = await manager({ signedIn: true, preferred: "hosted:w1" });
    expect((await m.scopeFor("win", { kind: "none" })).scope).toEqual({
      kind: "hosted",
      workspaceId: "w1",
    });
  });

  test("signed out, it shows the start screen and remembers what it wanted", async () => {
    const m = await manager({ signedIn: false, preferred: "hosted:w1" });
    const info = await m.scopeFor("win", { kind: "none" });
    expect(info.scope).toBeNull();
    expect(info.wanted).toEqual({ kind: "hosted", workspaceId: "w1" });
  });

  test("windows open from the stored session without waiting for the server", async () => {
    const core = stalledCore();
    const m = await manager({ signedIn: true, preferred: "hosted:w1", fetch: core.fetch });
    expect((await m.scopeFor("win", { kind: "none" })).scope).toEqual({
      kind: "hosted",
      workspaceId: "w1",
    });
    expect(m.session.state.get().status).toBe("signed-in");
    // The server's answer arrives later and moves the session on.
    core.answer(Response.json({ message: "no" }, { status: 401 }));
    await until(() => m.session.state.get().status === "expired");
  });

  test("a folder window does not wait for the session at all", async () => {
    const m = await manager({
      signedIn: true,
      preferred: "hosted:w1",
      fetch: stalledCore().fetch,
    });
    const info = await m.scopeFor("win", { kind: "local", folder: { id: "/f", name: "f" } });
    expect(info.scope).toEqual({ kind: "local", workspaceId: null });
  });

  test("the scope is fixed until setScope, which applies on the next load", async () => {
    const m = await manager({ signedIn: true });
    expect((await m.scopeFor("win", { kind: "none" })).scope).toBeNull();
    await m.setScope("win", { kind: "hosted", workspaceId: "w2" });
    expect((await m.scopeFor("win", { kind: "none" })).scope).toEqual({
      kind: "hosted",
      workspaceId: "w2",
    });
    // New windows open it too.
    expect((await m.scopeFor("other", { kind: "none" })).scope?.kind).toBe("hosted");
  });
});

test("a workspace whose last window closed is busy until its database is closed", async () => {
  const m = await manager({
    signedIn: true,
    preferred: "hosted:w1",
    fetch: async () => Response.json({ user, workspaces: [] }),
  });
  await m.scopeFor("win", { kind: "none" });
  expect(await m.backendFor("win")).not.toBeNull();
  let closed = false;
  // Closing the last window quits the app on Windows and Linux, while this still runs.
  const closing = m.forget("win").then(() => (closed = true));
  expect(m.busy()).toBe(true);
  await m.closeAll();
  expect(m.busy()).toBe(false);
  await closing;
  expect(closed).toBe(true);
});

describe("signing out removes the account's copy from the device", () => {
  // The synced copy as a hosted window leaves it; `pendingUpload` leaves bytes not uploaded yet.
  async function copyOnDisk(options: { pendingUpload?: boolean } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "lydie-hosted-"));
    mkdirSync(join(dir, "hosted"));
    const path = join(dir, "hosted", hostedDatabaseName(user.id));
    const store = await openNodeStore({ path, mode: "synced" });
    if (options.pendingUpload) await store.uploads.set("attachment-1", "local");
    await store.close();
    return { dir, path };
  }

  test("once no window has it open", async () => {
    const { dir, path } = await copyOnDisk();
    const m = await manager({
      signedIn: true,
      preferred: "hosted:w1",
      fetch: async () => Response.json({ user, workspaces: [] }),
      dir,
    });
    await m.scopeFor("win", { kind: "none" });
    expect(await m.backendFor("win")).not.toBeNull();
    await m.signOut();
    await m.forgetWhenIdle();
    expect(existsSync(path)).toBe(true);
    await m.forget("win");
    await m.forgetWhenIdle();
    expect(existsSync(path)).toBe(false);
  });

  test("but keeps one with changes the server does not have", async () => {
    const { dir, path } = await copyOnDisk({ pendingUpload: true });
    const m = await manager({ signedIn: true, dir });
    await m.ready;
    await m.signOut();
    await m.forgetWhenIdle();
    expect(existsSync(path)).toBe(true);
  });

  test("and a copy left from an earlier sign-out goes at the next start", async () => {
    const { dir, path } = await copyOnDisk();
    const kv = fileKv(join(dir, "account.json"));
    await kv.set("lydie.signed-out-users", JSON.stringify([user.id]));
    await kv.flush();
    const m = await manager({ signedIn: false, dir });
    await m.ready;
    await m.forgetWhenIdle();
    expect(existsSync(path)).toBe(false);
  });
});

test("nodeFetch sends no Sec-Fetch headers", async () => {
  let seen: Record<string, string> = {};
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      seen = Object.fromEntries(request.headers);
      return Response.json({ ok: true }, { status: 201 });
    },
  });
  try {
    const response = await nodeFetch(`http://127.0.0.1:${server.port}/x`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(Object.keys(seen).some((k) => k.startsWith("sec-fetch"))).toBe(false);
    expect(seen.origin).toBeUndefined();
  } finally {
    server.stop(true);
  }
});

test("nodeFetch sends bytes as they are", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => new Response(await request.bytes()),
  });
  try {
    const image = new Uint8Array([137, 80, 78, 71, 0, 255]);
    const whole = new Uint8Array([1, ...image, 2]);
    const send = async (body: BodyInit) =>
      new Uint8Array(
        await (
          await nodeFetch(`http://127.0.0.1:${server.port}/`, { method: "PUT", body })
        ).arrayBuffer(),
      );
    expect(await send(image)).toEqual(image);
    // A part of a larger buffer.
    expect(await send(whole.subarray(1, 7))).toEqual(image);
    expect(new TextDecoder().decode(await send("héj"))).toBe("héj");
  } finally {
    await server.stop(true);
  }
});

test("the desktop app names itself in Origin and User-Agent", async () => {
  let seen: Record<string, string> = {};
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      seen = Object.fromEntries(request.headers);
      return Response.json({});
    },
  });
  try {
    await asDesktopApp(nodeFetch)(`http://127.0.0.1:${server.port}/auth/two-factor/verify-totp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(seen.origin).toBe("lydie://");
    expect(seen["user-agent"]).toBe(`Lydie-Desktop (${process.platform})`);
    expect(Object.keys(seen).some((k) => k.startsWith("sec-fetch"))).toBe(false);
  } finally {
    server.stop(true);
  }
});

describe("sign in with Google from the desktop app", () => {
  const RETURN = "lydie://auth/callback";

  function googleManager(
    opened: string[],
    signInReturn: string | null = RETURN,
    more: Partial<HostedManagerOptions> = {},
  ) {
    const dir = mkdtempSync(join(tmpdir(), "lydie-hosted-"));
    dirs.push(dir);
    return new HostedManager({
      dataDir: dir,
      apiUrl: API,
      secrets: memorySecrets(),
      kv: fileKv(join(dir, "account.json")),
      // The core: exchanges the one-time token for a session.
      fetch: async (url, init) =>
        url.endsWith("/auth/one-time-token/verify") &&
        JSON.parse(String(init?.body)).token === "ott-1"
          ? Response.json({ session: { token: "session-1" }, user })
          : Response.json(
              { error: { code: "BAD_REQUEST", message: "Invalid token" } },
              { status: 400 },
            ),
      openExternal: async (url) => void opened.push(url),
      signInReturn,
      ...more,
    });
  }

  // Where the core was told to send the browser back to, for the latest attempt.
  const returnTo = (opened: string[]) =>
    new URL(new URL(opened.at(-1) ?? "").searchParams.get("return_to") ?? "");

  async function stopsListening(url: URL) {
    const deadline = Date.now() + 20_000;
    const refused = () =>
      fetch(url).then(
        () => false,
        () => true,
      );
    while (!(await refused())) {
      if (Date.now() > deadline) throw new Error("still listening");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  // The return address the core was given for the latest attempt, as the core sends it back.
  function returnOf(opened: string[], params: string) {
    const start = new URL(opened.at(-1) ?? "");
    expect(start.origin + start.pathname).toBe(`${API}/v1/auth/social/google`);
    const back = new URL(start.searchParams.get("return_to") ?? "");
    expect(`${back.protocol}//${back.host}${back.pathname}`).toBe(RETURN);
    for (const [key, value] of new URLSearchParams(params)) back.searchParams.set(key, value);
    return back.toString();
  }

  test("opens the browser on the core and signs in when the deep link comes back", async () => {
    const opened: string[] = [];
    const m = googleManager(opened);
    const done = m.signInWith("google");
    await until(() => opened.length > 0);
    // Other deep links still go to windows.
    expect(m.takeSignInLink("lydie://open?doc=1")).toBe(false);
    expect(m.takeSignInLink(returnOf(opened, "login=ott-1"))).toBe(true);
    expect(await done).toEqual({ ...user, admin: false });
    expect(m.session.token()).toBe("session-1");
  });

  // Another page's link carries its own account's token: the fake core refuses it, so taking it
  // would end the attempt with an error.
  test("a return this attempt did not start is swallowed and the attempt keeps waiting", async () => {
    const opened: string[] = [];
    const m = googleManager(opened);
    const done = m.signInWith("google");
    await until(() => opened.length > 0);
    const state = new URL(returnOf(opened, "")).searchParams.get("login_state");
    const forged = [
      `${RETURN}?login=ott-other`,
      `${RETURN}?login=ott-other&login_state=`,
      `${RETURN}?login=ott-other&login_state=${"0".repeat(64)}`,
      `${RETURN}?login=ott-other&login_state=${state}0`,
      `${RETURN}?login=ott-other&login_state=é`,
    ];
    for (const link of forged) expect(m.takeSignInLink(link)).toBe(true);
    expect(m.takeSignInLink(returnOf(opened, "login=ott-1"))).toBe(true);
    expect(await done).toEqual({ ...user, admin: false });
  });

  test("a superseded attempt's return is not accepted for the newer one", async () => {
    const opened: string[] = [];
    const m = googleManager(opened);
    const first = m.signInWith("google").catch(() => {});
    await until(() => opened.length === 1);
    const firstReturn = returnOf(opened, "login=ott-other");
    const second = m.signInWith("google");
    await first;
    await until(() => opened.length === 2);
    expect(m.takeSignInLink(firstReturn)).toBe(true);
    expect(m.takeSignInLink(returnOf(opened, "login=ott-1"))).toBe(true);
    expect(await second).toEqual({ ...user, admin: false });
  });

  test("an error, a cancel or a newer attempt ends the wait with its code", async () => {
    const opened: string[] = [];
    const m = googleManager(opened);
    const browserOpened = (count: number) => until(() => opened.length === count);
    const codeOf = (promise: Promise<unknown>) =>
      promise.then(
        () => "resolved",
        (error: { code?: string }) => error.code,
      );

    const denied = codeOf(m.signInWith("google"));
    await browserOpened(1);
    m.takeSignInLink(returnOf(opened, "login_error=access_denied"));
    expect(await denied).toBe("access_denied");

    const cancelled = codeOf(m.signInWith("google"));
    await browserOpened(2);
    m.cancelSignInWith();
    expect(await cancelled).toBe("cancelled");

    const first = codeOf(m.signInWith("google"));
    await browserOpened(3);
    const second = m.signInWith("google");
    expect(await first).toBe("superseded");
    m.cancelSignInWith();
    await second.catch(() => {});
    // A late link after the app stopped waiting is swallowed, not routed to a window.
    expect(m.takeSignInLink(`${RETURN}?login=ott-1`)).toBe(true);
  });

  test("the browser comes back to the app on this computer, which then stops listening", async () => {
    const opened: string[] = [];
    let forward = 0;
    const m = googleManager(opened, RETURN, {
      listenForReturn,
      onSignedInFromBrowser: () => forward++,
    });
    const done = m.signInWith("google");
    await until(() => opened.length > 0);
    const back = returnTo(opened);
    expect(back.protocol + back.hostname + back.pathname).toBe("http:127.0.0.1/auth/callback");
    expect(Number(back.port)).toBeGreaterThan(0);

    // Another page's return, with its own account's token, is told so and changes nothing.
    const forged = new URL(back);
    forged.searchParams.set("login_state", "0".repeat(64));
    forged.searchParams.set("login", "ott-other");
    expect(await (await fetch(forged)).text()).toContain("no longer waiting");
    expect((await fetch(new URL("/", back))).status).toBe(404);

    back.searchParams.set("login", "ott-1");
    const page = await fetch(back);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Signed in to Lydie");
    expect(await done).toEqual({ ...user, admin: false });
    expect(m.session.token()).toBe("session-1");
    expect(forward).toBe(1);
    await stopsListening(back);
  });

  test("a cancelled attempt stops listening, and the next one listens anew", async () => {
    const opened: string[] = [];
    const m = googleManager(opened, RETURN, { listenForReturn });
    const first = m.signInWith("google").catch((error: { code?: string }) => error.code);
    await until(() => opened.length === 1);
    const firstBack = returnTo(opened);
    m.cancelSignInWith();
    expect(await first).toBe("cancelled");
    await stopsListening(firstBack);

    const second = m.signInWith("google").catch((error: { code?: string }) => error.code);
    await until(() => opened.length === 2);
    const back = returnTo(opened);
    back.searchParams.set("login_error", "access_denied");
    expect(await (await fetch(back)).text()).toContain("did not work");
    expect(await second).toBe("access_denied");
  });

  // Listeners that start when the test says so, in any order.
  function slowListeners() {
    const starts: { url: string; open: () => void; closed: boolean }[] = [];
    const listen = () => {
      const gate = Promise.withResolvers<void>();
      const start = {
        url: `http://127.0.0.1:${4000 + starts.length}/auth/callback`,
        open: () => gate.resolve(),
        closed: false,
      };
      starts.push(start);
      return gate.promise.then(() => ({ url: start.url, close: () => (start.closed = true) }));
    };
    return { starts, listen };
  }

  test("a cancel while the app starts to listen ends the attempt before the browser opens", async () => {
    const opened: string[] = [];
    const { starts, listen } = slowListeners();
    const m = googleManager(opened, RETURN, { listenForReturn: listen });
    const attempt = m.signInWith("google").catch((error: { code?: string }) => error.code);
    await until(() => starts.length === 1);
    m.cancelSignInWith();
    expect(await attempt).toBe("cancelled");
    starts[0]!.open();
    await Bun.sleep(0);
    expect(starts[0]!.closed).toBe(true);
    expect(opened).toEqual([]);
  });

  test("an older attempt that finishes listening last does not replace the newer one", async () => {
    const opened: string[] = [];
    const { starts, listen } = slowListeners();
    const m = googleManager(opened, RETURN, { listenForReturn: listen });
    const first = m.signInWith("google").catch((error: { code?: string }) => error.code);
    await until(() => starts.length === 1);
    const second = m.signInWith("google");
    await until(() => starts.length === 2);
    starts[1]!.open();
    await until(() => opened.length === 1);
    starts[0]!.open();
    expect(await first).toBe("superseded");
    await Bun.sleep(0);
    expect(starts[0]!.closed).toBe(true);
    expect(starts[1]!.closed).toBe(false);
    expect(opened).toHaveLength(1);
    expect(returnTo(opened).port).toBe("4001");
    m.cancelSignInWith();
    await second.catch(() => {});
  });

  test("an app that cannot listen is sent its deep link instead", async () => {
    const opened: string[] = [];
    const m = googleManager(opened, RETURN, {
      listenForReturn: async () => {
        throw new Error("EACCES");
      },
    });
    const done = m.signInWith("google");
    await until(() => opened.length > 0);
    expect(m.takeSignInLink(returnOf(opened, "login=ott-1"))).toBe(true);
    expect(await done).toEqual({ ...user, admin: false });
  });

  test("Apple goes the same way", async () => {
    const opened: string[] = [];
    const m = googleManager(opened);
    const done = m.signInWith("apple");
    await until(() => opened.length > 0);
    expect(new URL(opened[0]!).pathname).toBe("/v1/auth/social/apple");
    const back = returnTo(opened);
    back.searchParams.set("login", "ott-1");
    expect(m.takeSignInLink(back.toString())).toBe(true);
    expect(await done).toEqual({ ...user, admin: false });
  });

  test("a build that cannot receive the deep link says so", async () => {
    const m = googleManager([], null);
    const error = (await m.signInWith("google").catch((e: unknown) => e)) as { code: string };
    expect(error.code).toBe("unavailable");
    expect(m.takeSignInLink(`${RETURN}?login=x`)).toBe(false);
  });
});
