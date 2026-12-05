import { afterEach, expect, it } from "bun:test";

import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { removeTempDatabases, tempDatabase } from "../../test/temp.ts";
import { MARKDOWN_EXTRACT_VERSION, reextractIfStale } from "./extract.ts";

const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  await removeTempDatabases();
});

async function setup(stored: string | null) {
  const store = await openNodeStore({ path: tempDatabase() });
  stores.push(store);
  if (stored !== null) await store.meta.set("extract_version", stored);
  const runs: string[] = [];
  const runtime = {
    reindexBodies: async (workspaceId: string) => {
      runs.push(workspaceId);
      return { documents: 0 };
    },
  };
  return { store, runtime, runs };
}

it("re-extracts a database indexed by another version, then records this one", async () => {
  const { store, runtime, runs } = await setup("0");
  expect(await reextractIfStale(store, runtime, "ws")).toBe(true);
  expect(runs).toEqual(["ws"]);
  expect(await store.meta.get("extract_version")).toBe(MARKDOWN_EXTRACT_VERSION);
  expect(await reextractIfStale(store, runtime, "ws")).toBe(false);
  expect(runs).toEqual(["ws"]);
});

it("re-extracts a database from before versions were recorded", async () => {
  const { store, runtime, runs } = await setup(null);
  expect(await reextractIfStale(store, runtime, "ws")).toBe(true);
  expect(runs).toEqual(["ws"]);
});

it("keeps the old version when re-extracting fails, so the next open tries again", async () => {
  const { store } = await setup("0");
  const failing = {
    reindexBodies: async () => {
      throw new Error("locked");
    },
  };
  await expect(reextractIfStale(store, failing, "ws")).rejects.toThrow("locked");
  expect(await store.meta.get("extract_version")).toBe("0");
});
