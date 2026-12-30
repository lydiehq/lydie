import { describe, expect, test } from "bun:test";

import type { Fetch } from "./connection.ts";
import type { Connection } from "./connections.ts";
import { removeConnection, takersKey } from "./connections.ts";
import { cachedTakers, landingOf, refreshTakers } from "./takers.ts";

const HOUR = 60 * 60_000;
const NOW = 100 * HOUR;

const studio: Connection = {
  id: "https://api.example.test#ws1",
  apiUrl: "https://api.example.test",
  workspace: { id: "ws1", name: "Studio", url: "" },
  auth: {
    kind: "oauth",
    clientId: "c",
    tokenEndpoint: "https://api.example.test/oauth/token",
    accessToken: "at1",
    refreshToken: "rt1",
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
};
const RECIPES = [{ type: "recipe" as const, title: "Recipes" }];
const answer = () =>
  Response.json({ destinations: [{ type: "recipe", id: "c1", title: "Recipes" }] });

function setup(fetcher: Fetch, cachedHoursAgo?: number) {
  const data: Record<string, unknown> = { connections: [structuredClone(studio)] };
  if (cachedHoursAgo !== undefined) {
    data[takersKey(studio.id)] = { fetchedAt: NOW - cachedHoursAgo * HOUR, takers: RECIPES };
  }
  const store = {
    get: async (key: string) => structuredClone(data[key]),
    set: async (key: string, value: unknown) => void (data[key] = structuredClone(value)),
    remove: async (key: string) => void delete data[key],
  };
  return { data, store, fetcher, now: () => NOW };
}

const offline: Fetch = async () => {
  throw new TypeError("Failed to fetch");
};

describe("the collections that take clips", () => {
  test("are asked for with the connection's token, and remembered", async () => {
    const calls: { url: string; auth: string | null }[] = [];
    const d = setup(async (url, init) => {
      calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      return answer();
    });
    expect(await refreshTakers(studio.id, d)).toEqual(RECIPES);
    expect(calls).toEqual([
      {
        url: "https://api.example.test/v1/workspaces/ws1/inbox/destinations",
        auth: "Bearer at1",
      },
    ]);
    expect(await cachedTakers(studio.id, d.store, NOW + 23 * HOUR)).toEqual(RECIPES);
    expect(await cachedTakers(studio.id, d.store, NOW + 24 * HOUR)).toBeNull();
  });

  test("a refused token is refreshed", async () => {
    const d = setup(async (url, init) => {
      if (url.endsWith("/oauth/token")) {
        const workspace = studio.workspace;
        return Response.json({
          access_token: "at2",
          refresh_token: "rt2",
          expires_in: 3600,
          workspace,
        });
      }
      const auth = new Headers(init?.headers).get("Authorization");
      return auth === "Bearer at2" ? answer() : new Response("", { status: 401 });
    });
    expect(await refreshTakers(studio.id, d)).toEqual(RECIPES);
    expect(d.data.connections).toMatchObject([{ auth: { refreshToken: "rt2" } }]);
  });

  test("offline or in trouble, the last answer stands for a day", async () => {
    const down: Fetch = async () => new Response("Bad gateway", { status: 502 });
    for (const fetcher of [offline, down]) {
      expect(await refreshTakers(studio.id, setup(fetcher))).toBeNull();
      expect(await refreshTakers(studio.id, setup(fetcher, 2))).toEqual(RECIPES);
      expect(await refreshTakers(studio.id, setup(fetcher, 25))).toBeNull();
    }
  });

  test("a server without the query makes them unknown, whatever it said before", async () => {
    const d = setup(async () => new Response("", { status: 404 }), 2);
    expect(await refreshTakers(studio.id, d)).toBeNull();
    expect(await cachedTakers(studio.id, d.store, NOW)).toBeNull();
  });

  test("a type this version doesn't know is skipped", async () => {
    const destinations = [
      { type: "podcast", id: "c0", title: "Podcasts" },
      null,
      { type: "recipe", id: "c1", title: "Recipes" },
    ];
    const d = setup(async () => Response.json({ destinations }));
    expect(await refreshTakers(studio.id, d)).toEqual(RECIPES);
  });

  test("are forgotten with the workspace, also when it answers afterwards", async () => {
    const d = setup(offline, 2);
    await removeConnection(studio.id, d);
    expect(d.data[takersKey(studio.id)]).toBeUndefined();

    const late = setup(async () => {
      late.data.connections = [];
      return answer();
    });
    expect(await refreshTakers(studio.id, late)).toBeNull();
    expect(late.data[takersKey(studio.id)]).toBeUndefined();
  });
});

test("the line before saving, for the chosen type", () => {
  expect(landingOf(RECIPES, "recipe", false)).toEqual({
    text: "Lands in Recipes",
    action: "Use the inbox",
    save: "Save to Recipes",
  });
  expect(landingOf(RECIPES, "recipe", true)).toEqual({
    text: "Lands in the inbox",
    action: "Use Recipes",
    save: "Save to inbox",
  });
  expect(landingOf(RECIPES, "article", true)).toBeNull();
  expect(landingOf(null, "recipe", false)).toBeNull();
});
