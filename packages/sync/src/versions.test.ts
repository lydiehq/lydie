import { afterEach, describe, expect, test } from "bun:test";

import { createFakeCore } from "../test/fake-core.ts";
import { closeTestStores, openTestStore } from "../test/store.ts";
import { createHostedBackendParts } from "./hosted.ts";
import { createApiClient } from "./http.ts";
import { createSession } from "./session.ts";
import type { SecretStorage } from "./types.ts";
import { createHostedVersions, VERSIONS_OFFLINE } from "./versions.ts";
import type { HostedVersions } from "./versions.ts";

afterEach(() => closeTestStores());

const DOC = "0193a5e2-7c3b-7000-8000-000000000001";

function setup() {
  const core = createFakeCore();
  const api = createApiClient({
    baseUrl: "http://core.test",
    token: () => "token-1",
    fetch: core.fetch,
  });
  core.bodies.set(DOC, "third");
  const first = core.addVersion(DOC, "first");
  const second = core.addVersion(DOC, "second");
  return { core, versions: createHostedVersions(api, { timeoutMs: 1000 }), first, second };
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("hosted version history", () => {
  test("lists and reads the server's versions", async () => {
    const { core, versions, first, second } = setup();
    expect((await versions.list(DOC, 50)).map((v) => v.id)).toEqual([second.id, first.id]);
    expect((await versions.list(DOC, 1)).map((v) => v.id)).toEqual([second.id]);
    expect(core.requests.at(-1)).toEqual({
      method: "GET",
      path: `/v1/documents/${DOC}/versions`,
    });
    expect(await versions.get(DOC, first.id)).toEqual({ version: first, markdown: "first" });
    expect(await versions.get(DOC, "nope")).toBeNull();
  });

  test("restores on the server, which keeps the body it replaced", async () => {
    const { core, versions, first } = setup();
    const restored = await versions.restore(DOC, first.id);
    expect(core.requests.at(-1)).toEqual({
      method: "POST",
      path: `/v1/documents/${DOC}/versions/${first.id}/restore`,
    });
    expect(core.bodies.get(DOC)).toBe("first");
    const [newest, previous] = core.versions.get(DOC)!;
    expect(restored).toEqual({
      versionId: newest!.version.id,
      previousVersionId: previous!.version.id,
      version: `body-${newest!.version.id}`,
    });
    expect(previous).toMatchObject({ markdown: "third", version: { kind: "before_write" } });
    expect(await versions.restore(DOC, "nope")).toBeNull();
  });

  test("says so, without waiting, when the server cannot be reached", async () => {
    const { core, versions, first } = setup();
    core.hook = () => "network";
    for (const attempt of [
      versions.list(DOC, 50),
      versions.get(DOC, first.id),
      versions.restore(DOC, first.id),
    ]) {
      expect(await caught(attempt)).toMatchObject({ code: "internal", message: VERSIONS_OFFLINE });
    }
  });

  test("gives up on a server that does not answer", async () => {
    // A stalled connection: nothing comes back until the request is given up.
    const stalled = (_input: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    const api = createApiClient({ baseUrl: "http://core.test", token: () => "t", fetch: stalled });
    const versions = createHostedVersions(api, { timeoutMs: 50 });
    const started = Date.now();
    expect(await caught(versions.get(DOC, "v1"))).toMatchObject({ message: VERSIONS_OFFLINE });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("passes the server's own errors on", async () => {
    const { core, versions } = setup();
    expect(await caught(versions.list("0193a5e2-7c3b-7000-8000-00000000ffff", 50))).toMatchObject({
      code: "not_found",
      message: "No such document",
    });
    core.hook = () =>
      new Response(JSON.stringify({ error: { code: "forbidden", message: "No access" } }), {
        status: 403,
      });
    expect(await caught(versions.list(DOC, 50))).toMatchObject({
      code: "forbidden",
      message: "No access",
    });
  });
});

describe("a hosted window's runtime", () => {
  test("gets the server's version history", async () => {
    const core = createFakeCore();
    core.bodies.set(DOC, "now");
    const kept = core.addVersion(DOC, "then");
    const data = new Map<string, string>();
    const secrets: SecretStorage = {
      get: async (key) => data.get(key) ?? null,
      set: async (key, value) => void data.set(key, value),
      delete: async (key) => void data.delete(key),
    };
    const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    let given: HostedVersions | null = null;
    const parts = await createHostedBackendParts({
      scope: { kind: "hosted", workspaceId: "ws-1" },
      baseUrl: "http://core.test",
      version: "2026-11-12",
      secrets,
      session,
      openStore: async () => (await openTestStore("synced")).store,
      createRuntime: ({ versions }) => {
        given = versions;
        return null;
      },
    });
    expect(await given!.get(DOC, kept.id)).toEqual({ version: kept, markdown: "then" });
    await parts.close();
  });
});
