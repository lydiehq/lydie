import { describe, expect, test } from "bun:test";

import type { PendingSignInStorage, SessionState } from "@lydie/sync";

import { beginSignIn, finishSignIn, forgetSignIn } from "./provider-sign-in.ts";

function memoryStorage(): PendingSignInStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

function fakeSession(status: "signed-in" | "signed-out" = "signed-out") {
  const tokens: string[] = [];
  const state = { status } as SessionState;
  return {
    tokens,
    socialUrl: (_provider: string, returnTo: string) =>
      `https://api.test/social?return_to=${encodeURIComponent(returnTo)}`,
    load: async () => state,
    state: { get: () => state } as never,
    signInWithToken: async (token: string) => {
      tokens.push(token);
      return {} as never;
    },
  };
}

// The page the provider sends back to: `return_to` with the token added.
function returned(url: string, params: Record<string, string>): URL {
  const back = new URL(decodeURIComponent(new URL(url).searchParams.get("return_to") ?? ""));
  for (const [key, value] of Object.entries(params)) back.searchParams.set(key, value);
  return back;
}

const noReplace = () => {};

describe("provider sign-in", () => {
  test("the intent comes back through localStorage alone", async () => {
    const storage = memoryStorage();
    const session = fakeSession();
    const { url } = beginSignIn(session, "google", {
      returnTo: "https://app.test/",
      intent: { then: "handoff" },
      storage,
    });
    const back = returned(url, { login: "token-1" });
    const finished = await finishSignIn(session, { url: back, storage, replaceUrl: noReplace });
    expect(finished).toEqual({ intent: { then: "handoff" }, error: null });
    expect(session.tokens).toEqual(["token-1"]);
    expect(storage.data.has("lydie:sign-in-intents")).toBe(false);
  });

  test("an error keeps the intent", async () => {
    const storage = memoryStorage();
    const session = fakeSession();
    const { url } = beginSignIn(session, "google", {
      returnTo: "https://app.test/",
      intent: { then: "handoff" },
      storage,
    });
    const back = returned(url, { login_error: "access_denied" });
    expect(await finishSignIn(session, { url: back, storage, replaceUrl: noReplace })).toEqual({
      intent: { then: "handoff" },
      error: "access_denied",
    });
    expect(session.tokens).toEqual([]);
  });

  test("a forgotten sign-in only signs in", async () => {
    const storage = memoryStorage();
    const session = fakeSession();
    const { url, nonce } = beginSignIn(session, "google", {
      returnTo: "https://app.test/",
      intent: { then: "handoff" },
      storage,
    });
    forgetSignIn(nonce, storage);
    const back = returned(url, { login: "token-1" });
    expect(await finishSignIn(session, { url: back, storage, replaceUrl: noReplace })).toEqual({
      intent: null,
      error: null,
    });
  });

  test("a return this browser did not start is ignored and leaves the URL", async () => {
    const storage = memoryStorage();
    const session = fakeSession();
    const replaced: string[] = [];
    const back = new URL("https://app.test/?login=stranger&login_state=abc");
    const finished = await finishSignIn(session, {
      url: back,
      storage,
      replaceUrl: (url) => replaced.push(url.toString()),
    });
    expect(finished).toBeNull();
    expect(session.tokens).toEqual([]);
    expect(replaced).toEqual(["https://app.test/"]);
  });

  test("not a return", async () => {
    const session = fakeSession();
    expect(
      await finishSignIn(session, {
        url: new URL("https://app.test/d/x"),
        storage: memoryStorage(),
        replaceUrl: noReplace,
      }),
    ).toBeNull();
  });
});
