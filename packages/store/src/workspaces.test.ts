import { afterEach, describe, expect, it } from "bun:test";

import { queries } from "./index.ts";
import { closeTestStores, nextLive, openTestStore, rejection } from "./test-utils.ts";

const WS = "0193a5e2-7c3b-7000-8000-000000000001";

afterEach(closeTestStores);

describe("a local workspace's row", () => {
  it("is written once and renamed through workspace.rename", async () => {
    const { store, runtime } = await openTestStore();
    expect(await store.query(queries.workspace(WS))).toEqual([]);
    await store.workspaces.put({ id: WS, name: "My notes" });
    await store.workspaces.put({ id: WS, name: "My notes" });
    expect(await store.query(queries.workspace(WS))).toEqual([
      { id: WS, name: "My notes", image: null, slug: null },
    ]);

    const live = store.live(queries.workspace(WS));
    await nextLive(live, (rows) => rows[0]?.name === "My notes");
    const renamed = await runtime.ops.workspace.rename({ workspaceId: WS, name: "Work" });
    expect(renamed).toMatchObject({ id: WS, name: "Work", slug: null, role: "owner" });
    await nextLive(live, (rows) => rows[0]?.name === "Work");
    void live.close();

    expect(await runtime.history.undo()).toBe(true);
    expect((await store.query(queries.workspace(WS)))[0]?.name).toBe("My notes");
  });

  it("cannot take a slug", async () => {
    const { store, runtime } = await openTestStore();
    await store.workspaces.put({ id: WS, name: "My notes" });
    const error = await rejection(runtime.ops.workspace.rename({ workspaceId: WS, slug: "w" }));
    expect(String(error)).toContain("Only a cloud workspace has a slug");
  });
});
