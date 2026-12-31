import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";

import { resolveWorkspace } from "./hosted.ts";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => localStorage.clear());

const ACME = { id: "0193a5e2-7c3b-7def-8a1b-00000000000a", name: "Acme", slug: "acme" };

function signedIn(id: string, workspaces: (typeof ACME)[] | "offline") {
  return {
    user: () => ({ id, email: `${id}@example.com`, name: id }),
    workspaces: async () => {
      if (workspaces === "offline") throw new Error("offline");
      return workspaces;
    },
  } as unknown as Parameters<typeof resolveWorkspace>[0];
}

test("a workspace listed before opens offline, by slug or id", async () => {
  expect(await resolveWorkspace(signedIn("maya", [ACME]), "acme")).toBe(ACME.id);
  expect(await resolveWorkspace(signedIn("maya", "offline"), "acme")).toBe(ACME.id);
  expect(await resolveWorkspace(signedIn("maya", "offline"), ACME.id)).toBe(ACME.id);
});

test("what another user listed in this browser is not taken as one's own", async () => {
  await resolveWorkspace(signedIn("maya", [ACME]), "acme");
  expect(await resolveWorkspace(signedIn("noah", []), "acme")).toBeNull();
  expect(await resolveWorkspace(signedIn("noah", []), ACME.id)).toBeNull();
});
