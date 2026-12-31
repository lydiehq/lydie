import { describe, expect, test } from "bun:test";

import { CLIPPER_EXTENSION_IDS } from "@lydie/contract";
import type { HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";

import {
  decide,
  describeScope,
  FIREFOX_CLIPPER_HOSTS,
  loadRequest,
  redirectOf,
  safeLogo,
  workspacesFor,
} from "./oauth-consent.ts";
import type { ConsentApi } from "./oauth-consent.ts";

// A fake of the server's consent routes.
function fakeServer() {
  const calls: { id: string; input: unknown }[] = [];
  const pending = new Map([
    [
      "req1",
      {
        id: "req1",
        client: {
          name: "Claude",
          redirectHost: "claude.ai",
          logoUri: "https://claude.ai/logo.png",
        },
        scopes: ["docs:read", "docs:write"],
        expiresAt: "2026-11-13T04:00:00.000Z",
      },
    ],
  ]);
  const call = async (id: string, input: Record<string, unknown>) => {
    calls.push({ id, input });
    const found = pending.get(String(input.id));
    if (!found) throw Object.assign(new Error("No such request"), { status: 404 });
    if (id === "oauth.getRequest") return found;
    pending.delete(found.id);
    return {
      redirectTo: input.approve
        ? "https://claude.ai/callback?code=abc&state=s"
        : "https://claude.ai/callback?error=access_denied&state=s",
    };
  };
  // The fake answers only the two consent operations.
  return { api: { call } as unknown as ConsentApi, calls };
}

describe("OAuth consent", () => {
  test("loads a pending request; an unknown or used one is gone", async () => {
    const { api } = fakeServer();
    const loaded = await loadRequest(api, "req1");
    expect(loaded.status).toBe("ok");
    if (loaded.status === "ok") expect(loaded.request.client.name).toBe("Claude");
    expect(await loadRequest(api, "nope")).toEqual({ status: "gone" });
  });

  test("approving sends the workspace and scopes and returns where to go", async () => {
    const { api, calls } = fakeServer();
    const to = await decide(api, "req1", {
      approve: true,
      workspaceId: "w1",
      scopes: ["docs:read"],
    });
    expect(to).toContain("code=abc");
    expect(calls.at(-1)).toEqual({
      id: "oauth.decide",
      input: { id: "req1", approve: true, workspaceId: "w1", scopes: ["docs:read"] },
    });
    // Used once.
    expect(await loadRequest(api, "req1")).toEqual({ status: "gone" });
  });

  test("denying returns the app's error redirect", async () => {
    const { api } = fakeServer();
    expect(await decide(api, "req1", { approve: false })).toContain("error=access_denied");
  });

  test("an app that only adds says where it can add and what it can see", () => {
    expect(describeScope("inbox:write")).toBe(
      "Add to your inbox and to collections set to take clips, and see those collections' names",
    );
  });

  test("an unknown scope reads as written; logos only over http(s)", () => {
    expect(describeScope("custom:thing")).toBe("custom:thing");
    expect(safeLogo("https://x.test/l.png")).toBe("https://x.test/l.png");
    expect(safeLogo("javascript:alert(1)")).toBeNull();
    expect(safeLogo(null)).toBeNull();
  });
});

describe("redirectOf", () => {
  const other = "abcdefghijklmnopabcdefghijklmnop";
  const sha1 = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";

  test("only Lydie's own extension goes without its id", () => {
    expect(redirectOf(`${CLIPPER_EXTENSION_IDS.chrome[0]}.chromiumapp.org`)).toEqual({
      kind: "clipper",
    });
    expect(redirectOf(`${other}.chromiumapp.org`)).toEqual({ kind: "extension", id: other });
    expect(redirectOf(`${sha1}.extensions.allizom.org`)).toEqual({ kind: "extension", id: sha1 });
    // A Chrome id under Firefox's host is not the clipper.
    expect(redirectOf(`${CLIPPER_EXTENSION_IDS.chrome[0]}.extensions.allizom.org`).kind).toBe(
      "extension",
    );
  });

  test("the Firefox hosts are the hashes of the clipper's Firefox ids", () => {
    const hashes = CLIPPER_EXTENSION_IDS.firefox.map((id) =>
      new Bun.CryptoHasher("sha1").update(id).digest("hex"),
    );
    expect(FIREFOX_CLIPPER_HOSTS).toEqual(hashes);
    expect(redirectOf(`${hashes[0]}.extensions.allizom.org`)).toEqual({ kind: "clipper" });
  });

  test("any other host is shown as it is", () => {
    for (const host of ["claude.ai", `${other}.chromiumapp.org.evil.test`, "chromiumapp.org"]) {
      expect(redirectOf(host)).toEqual({ kind: "site", host });
    }
  });
});

test("an app that adds to the inbox is not offered workspaces where the person is a guest", () => {
  const workspace = (id: string, role: HostedWorkspaceSummary["role"]) => ({
    id,
    name: id,
    role,
    createdAt: "2026-11-13T04:00:00.000Z",
    updatedAt: "2026-11-13T04:00:00.000Z",
  });
  const all = [workspace("a", "guest"), workspace("b", "member"), workspace("c", "owner")];
  expect(workspacesFor(["inbox:write"], all).map((w) => w.id)).toEqual(["b", "c"]);
  expect(workspacesFor(["docs:read"], all).map((w) => w.id)).toEqual(["a", "b", "c"]);
});
