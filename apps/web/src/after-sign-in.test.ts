import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Session, SessionState } from "@lydie/sync";

import { completeProviderReturn, createAccount, ownAddress } from "./hosted.ts";
import { pageAfterSignIn } from "./routes.ts";

beforeAll(() => GlobalRegistrator.register({ url: "https://app.test/" }));
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("the page asked for before a sign-in", () => {
  test("is kept when every workspace has it", () => {
    for (const page of ["/settings/account", "/settings", "/trash", "/template/reading-list"]) {
      expect(pageAfterSignIn(page)).toBe(page);
    }
  });

  test("is not when it belongs to one workspace, is outside the app or is not a page", () => {
    const refused = [
      null,
      "",
      "/",
      "/d/0193a5e27c3b7def8a1b00000000000a",
      "/chats/1",
      "/w/acme/settings/account",
      "/invite",
      "/settingsx",
      "https://evil.test/settings/account",
      "//evil.test/settings/account",
      "/\\evil.test/settings/account",
      "javascript:alert(1)//settings/account",
      "/settings/../invite",
      "/settings/%2e%2e/invite",
    ];
    expect(refused.filter((page) => pageAfterSignIn(page) !== null)).toEqual([]);
  });
});

test("only an address of the app is gone back to", () => {
  expect(ownAddress("/w/acme/d/1?x=1#part")).toBe("/w/acme/d/1?x=1#part");
  expect(ownAddress("//evil.test/w/acme")).toBeNull();
  expect(ownAddress("https://evil.test/")).toBeNull();
  expect(ownAddress(undefined)).toBeNull();
});

test("a page asked for comes back from a sign-in with Google", async () => {
  let left = "";
  const state = { status: "signed-out" } as SessionState;
  const session = {
    baseUrl: "https://api.test",
    api: {},
    load: async () => state,
    state: { get: () => state, subscribe: () => () => {} },
    socialUrl: (_: string, back: string) => {
      left = back;
      return "https://app.test/#left";
    },
    signInWithToken: async () => ({}),
  } as unknown as Session;
  const scopes = { set: async () => {} };
  const account = createAccount({
    session,
    scopes,
    scope: { kind: "local", workspaceId: null },
    wanted: null,
    localWorkspace: () => null,
    handoff: null,
    sync: null,
  });
  void account.signInWith("google", { at: "/settings/account" });
  const back = new URL(left);
  back.searchParams.set("login", "token-1");
  window.history.replaceState(null, "", back.toString());
  expect(await completeProviderReturn(session, scopes)).toEqual({
    then: null,
    at: "/settings/account",
    error: null,
  });
});
