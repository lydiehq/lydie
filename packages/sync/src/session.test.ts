import { describe, expect, test } from "bun:test";

import { createFakeCore } from "../test/fake-core.ts";
import { waitFor } from "../test/wait.ts";
import { isApiError } from "./http.ts";
import type { ApiError } from "./http.ts";
import {
  acceptProviderReturn,
  beginProviderSignIn,
  createPkce,
  createScopePreference,
  createSession,
  DIFFERENT_ACCOUNT,
  formatScope,
  hostedDatabaseName,
  MAX_PENDING_SIGN_INS,
  parseScope,
  PROVIDER_SIGN_IN_TTL_MS,
  PROVIDER_STATE_PARAM,
  readProviderReturn,
  sessionStorageKey,
  storedSessionUserId,
  withoutProviderReturn,
} from "./session.ts";
import type { SecretStorage } from "./types.ts";

function memorySecrets(): SecretStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    delete: async (key) => void data.delete(key),
  };
}

describe("session", () => {
  test("signs in, stores the token in secret storage and restores it", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test/", secrets, fetch: core.fetch });
    const user = await session.signIn({ email: "ada@x.dev", password: "password1234" });
    expect(user).toMatchObject({ id: "user-ada@x.dev", email: "ada@x.dev" });
    expect(session.token()).toBe("token-ada@x.dev");
    expect(JSON.parse(secrets.data.get("lydie.session:http://core.test")!)).toMatchObject({
      token: "token-ada@x.dev",
    });

    const again = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    expect((await again.restore()).status).toBe("signed-in");
    expect(again.user()?.id).toBe("user-ada@x.dev");

    // What a window reads before it has a session, to open that user's database early.
    const raw = secrets.data.get(sessionStorageKey("http://core.test/")) ?? null;
    expect(storedSessionUserId(raw)).toBe("user-ada@x.dev");
    await again.signOut();
    expect(
      storedSessionUserId(secrets.data.get(sessionStorageKey("http://core.test")) ?? null),
    ).toBeNull();
  });

  test("a provider sign-in: the URL to start it, and the one-time token it returns", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    expect(session.socialUrl("google", "https://lydie.co/app/")).toBe(
      "http://core.test/v1/auth/social/google?return_to=https%3A%2F%2Flydie.co%2Fapp%2F",
    );
    const back = new URL("https://lydie.co/app/?x=1&login=one-time-ada");
    const result = readProviderReturn(back);
    expect(result).toEqual({ token: "one-time-ada" });
    expect(withoutProviderReturn(back).toString()).toBe("https://lydie.co/app/?x=1");
    expect(readProviderReturn(new URL("https://lydie.co/app/?login_error=access_denied"))).toEqual({
      error: "access_denied",
    });
    expect(readProviderReturn(new URL("https://lydie.co/app/"))).toBeNull();

    const user = await session.signInWithToken("one-time-ada");
    expect(user.email).toBe("ada@gmail.test");
    expect(session.token()).toBe("token-google-ada");
    const again = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    expect((await again.restore()).status).toBe("signed-in");

    let failed = false;
    await session.signInWithToken("used-or-wrong").catch(() => (failed = true));
    expect(failed).toBe(true);
  });

  test("a challenge goes with the start and its verifier with the token; without them nothing is added", async () => {
    const core = createFakeCore();
    const bodies: unknown[] = [];
    core.hook = ({ path, body }) => {
      if (path === "/auth/one-time-token/verify") bodies.push(body);
      return undefined;
    };
    const session = createSession({
      baseUrl: "http://core.test",
      secrets: memorySecrets(),
      fetch: core.fetch,
    });
    const { verifier, challenge } = await createPkce();
    expect(challenge).toBe(new Bun.CryptoHasher("sha256").update(verifier).digest("base64url"));
    const url = new URL(session.socialUrl("google", "lydie://auth/callback", challenge));
    expect(url.searchParams.get("code_challenge")).toBe(challenge);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.toString()).not.toContain(verifier);
    await session.signInWithToken("one-time-ada", { verifier });
    await session.signInWithToken("one-time-ada");
    expect(bodies).toEqual([
      { token: "one-time-ada", code_verifier: verifier },
      { token: "one-time-ada" },
    ]);
  });

  test("signing in again replaces this account's session only, and ends the one it does not keep", async () => {
    const core = createFakeCore();
    const session = createSession({
      baseUrl: "http://core.test",
      secrets: memorySecrets(),
      fetch: core.fetch,
    });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    const mine = session.token()!;
    const refused = await session
      .signInWithToken("one-time-ada", { sameUserAs: session.user()!.id })
      .catch((error: { code?: string }) => error.code);
    expect(refused).toBe(DIFFERENT_ACCOUNT);
    expect(session.token()).toBe(mine);
    expect(core.sessions.has("token-google-ada")).toBe(false);

    core.sessions.set("older", "user-google-ada");
    core.hook = ({ path }) =>
      path === "/auth/sign-in/social"
        ? Response.json({
            token: "newer",
            user: { id: session.user()!.id, email: "ada@x.dev", name: "Ada" },
          })
        : undefined;
    await session.signInWithApple(
      { identityToken: "identity", nonce: "raw" },
      { sameUserAs: session.user()!.id },
    );
    expect(session.token()).toBe("newer");
    await waitFor(() => !core.sessions.has(mine));
    expect(core.sessions.has("older")).toBe(true);
  });

  test("the server's providers: what it lists, and none from an older or absent server", async () => {
    const asked: string[] = [];
    let answer: () => Response = () => {
      throw new TypeError("offline");
    };
    const session = createSession({
      baseUrl: "http://core.test",
      secrets: memorySecrets(),
      fetch: async (url) => {
        asked.push(url);
        return answer();
      },
    });
    expect(await session.signInProviders()).toEqual([]);
    answer = () => Response.json({ error: { code: "not_found", message: "No" } }, { status: 404 });
    expect(await session.signInProviders()).toEqual([]);
    answer = () => Response.json({ providers: ["apple", "google", "somebody"] });
    expect(await session.signInProviders()).toEqual(["google", "apple"]);
    const before = asked.length;
    await session.signInProviders();
    expect(asked).toHaveLength(before);
    expect(new Set(asked)).toEqual(new Set(["http://core.test/v1/auth/social"]));
  });

  test("a wrong password fails without touching the stored session", async () => {
    const core = createFakeCore();
    const session = createSession({
      baseUrl: "http://core.test",
      secrets: memorySecrets(),
      fetch: core.fetch,
    });
    const error = await session.signIn({ email: "a@x", password: "nope" }).catch((e: Error) => e);
    expect((error as Error).message).toContain("401");
    expect(session.state.get().status).toBe("signed-out");
  });

  test("a 401 on any request marks the session expired; signing in again recovers", async () => {
    const core = createFakeCore();
    const session = createSession({
      baseUrl: "http://core.test",
      secrets: memorySecrets(),
      fetch: core.fetch,
    });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    core.sessions.clear();
    await session.workspaces().catch(() => {});
    expect(session.state.get()).toMatchObject({
      status: "expired",
      user: { id: "user-ada@x.dev" },
    });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    expect(session.state.get().status).toBe("signed-in");
  });

  test("once expired, authenticated requests fail at once without reaching the server", async () => {
    const core = createFakeCore();
    const session = createSession({
      baseUrl: "http://core.test",
      secrets: memorySecrets(),
      fetch: core.fetch,
    });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    core.sessions.clear();
    await session.workspaces().catch(() => {});
    expect(session.state.get().status).toBe("expired");

    core.requests.length = 0;
    const refused = await session.api.get("/v1/workspaces/w1/publications").catch((e) => e);
    expect(isApiError(refused) && refused.kind === "auth" && refused.status === 401).toBe(true);
    expect((refused as ApiError).code).toBe("unauthenticated");
    await session.api.post("/v1/workspaces/w1/activity/query", {}).catch(() => {});
    await session.api.get("/v1/collab/token").catch(() => {});
    expect(core.requests).toEqual([]);
    // Signing in is not an authenticated request, and lifts it.
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    expect(await session.workspaces()).toEqual([]);
    expect(core.requests.map((r) => r.path)).toContain("/v1/workspaces");
  });

  test("restore keeps a stored session offline and expires it when the server refuses it", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });

    core.hook = () => "network";
    const offline = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    expect((await offline.restore()).status).toBe("signed-in");

    core.hook = null;
    core.sessions.clear();
    const refused = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    expect((await refused.restore()).status).toBe("expired");
  });

  test("load signs in from the stored session without the network; check gives up when stalled", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });

    const fetches: string[] = [];
    const stalled = createSession({
      baseUrl: "http://core.test",
      secrets,
      checkTimeoutMs: 20,
      // Never answers; fails only when the request is aborted.
      fetch: (input, init) => {
        fetches.push(input);
        return new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
        );
      },
    });
    expect(await stalled.load()).toMatchObject({
      status: "signed-in",
      user: { id: "user-ada@x.dev" },
    });
    expect(fetches).toEqual([]);
    expect((await stalled.check()).status).toBe("signed-in");
    expect(fetches).toEqual(["http://core.test/auth/get-session"]);
  });

  test("a sign-out while the picture is being set stays signed out", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    let asked!: () => void;
    const reached = new Promise<void>((resolve) => (asked = resolve));
    core.hook = async ({ path }) => {
      if (path === "/auth/update-user") return Response.json({ status: true });
      if (path !== "/auth/get-session") return undefined;
      asked();
      await held;
      return undefined;
    };
    const setting = session.setImage("https://example.com/me.png");
    let failed: unknown = null;
    void setting.catch((error: unknown) => (failed = error));
    await reached;
    await session.signOut();
    answer();
    await setting.catch(() => {});
    expect(failed).not.toBeNull();
    expect(session.state.get().status).toBe("signed-out");
    expect(secrets.data.size).toBe(0);
  });

  test("load does not bring back a token the server refused", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    core.sessions.clear();
    await session.workspaces().catch(() => {});
    expect(session.state.get().status).toBe("expired");
    expect((await session.load()).status).toBe("expired");
  });

  test("a sign-out that did not reach the server ends the session there at the next start", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const start = () =>
      createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch, revokeLater: true });
    const session = start();
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    const token = session.token()!;
    core.hook = () => "network";
    await session.signOut();
    expect(core.sessions.has(token)).toBe(true);
    core.hook = null;
    expect((await start().load()).status).toBe("signed-out");
    await waitFor(() => !core.sessions.has(token));
    // Nothing of it stays behind.
    await waitFor(
      async () => (await secrets.get("lydie.ended-sessions:http://core.test")) === null,
    );
  });

  test("a build too old for the server ends its session there once it is updated", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const start = () =>
      createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch, revokeLater: true });
    const session = start();
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    const token = session.token()!;
    core.hook = () =>
      Response.json({ error: { code: "client_outdated", message: "Old" } }, { status: 426 });
    await session.signOut();
    expect(session.state.get().status).toBe("signed-out");
    core.hook = null;
    await start().load();
    await waitFor(() => !core.sessions.has(token));
  });

  test("callers at the same time share one workspace list, but never a failed or another account's", async () => {
    const core = createFakeCore();
    const session = createSession({
      baseUrl: "http://core.test",
      secrets: memorySecrets(),
      fetch: core.fetch,
    });
    const answers: Array<(outcome: Response | "network") => void> = [];
    core.hook = ({ path }) =>
      path === "/v1/workspaces" ? new Promise((resolve) => answers.push(resolve)) : undefined;
    const listOf = (id: string) => Response.json({ workspaces: [{ id }] });

    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    const failing = [session.workspaces(), session.workspaces()];
    expect(answers).toHaveLength(1);
    answers[0]!("network");
    expect((await Promise.allSettled(failing)).map((r) => r.status)).toEqual([
      "rejected",
      "rejected",
    ]);

    const adas = session.workspaces();
    expect(answers).toHaveLength(2);
    await session.signOut();
    await session.signIn({ email: "bob@x.dev", password: "password1234" });
    const bobs = session.workspaces();
    expect(answers).toHaveLength(3);
    answers[1]!(listOf("adas"));
    await adas;
    // Ada's late answer does not end Bob's request.
    const bobsToo = session.workspaces();
    expect(answers).toHaveLength(3);
    answers[2]!(listOf("bobs"));
    expect((await bobs).map((w) => w.id)).toEqual(["bobs"]);
    expect((await bobsToo).map((w) => w.id)).toEqual(["bobs"]);
  });

  test("sign-out forgets the token", async () => {
    const core = createFakeCore();
    const secrets = memorySecrets();
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    await session.signOut();
    expect(session.state.get().status).toBe("signed-out");
    expect(secrets.data.size).toBe(0);
    expect(core.sessions.has("token-ada@x.dev")).toBe(false);
  });
});

describe("window scope", () => {
  test("formats and parses", () => {
    expect(formatScope({ kind: "local", workspaceId: null })).toBe("local");
    expect(formatScope({ kind: "hosted", workspaceId: "w1" })).toBe("hosted:w1");
    expect(parseScope("hosted:w1")).toEqual({ kind: "hosted", workspaceId: "w1" });
    expect(parseScope("local:abc")).toEqual({ kind: "local", workspaceId: "abc" });
    expect(parseScope("nonsense")).toBeNull();
    expect(Object.isFrozen(parseScope("hosted:w1"))).toBe(true);
    expect(hostedDatabaseName("u/1")).toBe("lydie-hosted-u_1.sqlite");
  });

  test("chooses once at startup; hosted without a session asks to sign in", async () => {
    const prefs = createScopePreference(memorySecrets());
    const local = { kind: "local", workspaceId: null } as const;
    expect(await prefs.choose({ status: "signed-out" }, local)).toMatchObject({
      reason: "fallback",
    });
    await prefs.set({ kind: "hosted", workspaceId: "w1" });
    expect(await prefs.choose({ status: "signed-out" }, local)).toMatchObject({
      scope: local,
      reason: "needs-sign-in",
      wanted: { kind: "hosted", workspaceId: "w1" },
    });
    const user = { id: "u", email: "", name: "", image: null };
    expect(await prefs.choose({ status: "expired", user }, local)).toMatchObject({
      scope: { kind: "hosted", workspaceId: "w1" },
      reason: "preferred",
    });
  });
});

describe("provider sign-in nonce", () => {
  function memoryStorage() {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
  }
  // What the core sends the browser back to: return_to with `login` (or `login_error`) added.
  function back(returnTo: string, params: Record<string, string>): URL {
    const url = new URL(returnTo);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  }
  const now = 1_000_000;

  test("return_to carries a fresh 256-bit nonce", () => {
    const storage = memoryStorage();
    const a = new URL(beginProviderSignIn(storage, "https://lydie.co/app/?x=1", now));
    expect(a.searchParams.get("x")).toBe("1");
    expect(a.searchParams.get(PROVIDER_STATE_PARAM)).toMatch(/^[0-9a-f]{64}$/);
    const b = new URL(beginProviderSignIn(storage, "https://lydie.co/app/", now));
    expect(b.searchParams.get(PROVIDER_STATE_PARAM)).not.toBe(
      a.searchParams.get(PROVIDER_STATE_PARAM),
    );
  });

  test("accepts the token when the nonce matches, once", () => {
    const storage = memoryStorage();
    const returnTo = beginProviderSignIn(storage, "https://lydie.co/app/", now);
    const url = back(returnTo, { login: "one-time" });
    expect(acceptProviderReturn(url, storage, { signedIn: false, now: now + 1000 })).toEqual({
      token: "one-time",
    });
    // Replayed: the sign-in is used up.
    expect(acceptProviderReturn(url, storage, { signedIn: false, now: now + 2000 })).toEqual({
      ignored: "no-sign-in",
    });
  });

  test("accepts an error code with a matching nonce", () => {
    const storage = memoryStorage();
    const returnTo = beginProviderSignIn(storage, "https://lydie.co/app/", now);
    const url = back(returnTo, { login_error: "access_denied" });
    expect(acceptProviderReturn(url, storage, { signedIn: false, now })).toEqual({
      error: "access_denied",
    });
  });

  test("ignores a token when this tab started no sign-in (a link someone sent)", () => {
    const storage = memoryStorage();
    const url = new URL("https://lydie.co/app/?login=attacker&login_state=abc");
    expect(acceptProviderReturn(url, storage, { signedIn: false, now })).toEqual({
      ignored: "no-sign-in",
    });
  });

  test("ignores a token with a missing or wrong nonce; the real sign-in still finishes", () => {
    const storage = memoryStorage();
    const returnTo = beginProviderSignIn(storage, "https://lydie.co/app/", now);
    expect(
      acceptProviderReturn(new URL("https://lydie.co/app/?login=attacker"), storage, {
        signedIn: false,
        now,
      }),
    ).toEqual({ ignored: "mismatch" });
    const wrong = new URL(`https://lydie.co/app/?login=attacker&login_state=${"0".repeat(64)}`);
    expect(acceptProviderReturn(wrong, storage, { signedIn: false, now })).toEqual({
      ignored: "mismatch",
    });
    expect(
      acceptProviderReturn(back(returnTo, { login: "mine" }), storage, { signedIn: false, now }),
    ).toEqual({ token: "mine" });
  });

  test("started in one tab, returned in another (shared storage)", () => {
    // Both tabs see the same localStorage; the framed app continues in a noopener tab.
    const shared = memoryStorage();
    const returnTo = beginProviderSignIn(shared, "https://lydie.co/app/", now);
    const inTabB = back(returnTo, { login: "one-time" });
    expect(acceptProviderReturn(inTabB, shared, { signedIn: false, now: now + 5000 })).toEqual({
      token: "one-time",
    });
    expect(acceptProviderReturn(inTabB, shared, { signedIn: false, now: now + 6000 })).toEqual({
      ignored: "no-sign-in",
    });
  });

  test("repeated clicks: each pending sign-in works, at most a few are kept", () => {
    const storage = memoryStorage();
    const starts = Array.from({ length: MAX_PENDING_SIGN_INS + 1 }, (_, i) =>
      beginProviderSignIn(storage, "https://lydie.co/app/", now + i),
    );
    // The oldest was dropped.
    expect(
      acceptProviderReturn(back(starts[0]!, { login: "a" }), storage, { signedIn: false, now }),
    ).toEqual({ ignored: "mismatch" });
    // Any of the others finishes, and only once; the rest stay.
    expect(
      acceptProviderReturn(back(starts[1]!, { login: "b" }), storage, { signedIn: false, now }),
    ).toEqual({ token: "b" });
    expect(
      acceptProviderReturn(back(starts[1]!, { login: "b" }), storage, { signedIn: false, now }),
    ).toEqual({ ignored: "mismatch" });
    expect(
      acceptProviderReturn(back(starts.at(-1)!, { login: "d" }), storage, { signedIn: false, now }),
    ).toEqual({ token: "d" });
  });

  test("ignores a token after the sign-in expired", () => {
    const storage = memoryStorage();
    const returnTo = beginProviderSignIn(storage, "https://lydie.co/app/", now);
    const url = back(returnTo, { login: "one-time" });
    expect(
      acceptProviderReturn(url, storage, {
        signedIn: false,
        now: now + PROVIDER_SIGN_IN_TTL_MS + 1,
      }),
    ).toEqual({ ignored: "expired" });
  });

  test("never replaces a signed-in session", () => {
    const storage = memoryStorage();
    const returnTo = beginProviderSignIn(storage, "https://lydie.co/app/", now);
    const url = back(returnTo, { login: "one-time" });
    expect(acceptProviderReturn(url, storage, { signedIn: true, now })).toEqual({
      ignored: "signed-in",
    });
  });

  test("ignores corrupt stored state", () => {
    const storage = memoryStorage();
    storage.setItem("lydie:provider-sign-ins", "{not json");
    const url = new URL("https://lydie.co/app/?login=x&login_state=y");
    expect(acceptProviderReturn(url, storage, { signedIn: false, now })).toEqual({
      ignored: "no-sign-in",
    });
  });

  test("not a provider return: null, and the pending sign-in stays", () => {
    const storage = memoryStorage();
    beginProviderSignIn(storage, "https://lydie.co/app/", now);
    expect(
      acceptProviderReturn(new URL("https://lydie.co/app/"), storage, { signedIn: false }),
    ).toBeNull();
    expect(storage.data.size).toBe(1);
  });

  test("the nonce is stripped with the return parameters", () => {
    const url = new URL("https://lydie.co/app/?x=1&login=t&login_state=n");
    expect(withoutProviderReturn(url).toString()).toBe("https://lydie.co/app/?x=1");
  });
});
