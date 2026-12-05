import { describe, expect, it } from "bun:test";

import { createRuntime } from "./index.ts";
import { createMemoryPorts } from "./memory/index.ts";

const WS = "0190a000-0000-7000-8000-000000000001";
const AT = "2026-11-12T09:00:00.000Z";

function setup(slug: string | null) {
  const ports = createMemoryPorts();
  ports.state.workspaces.set(WS, {
    id: WS,
    name: "My notes",
    slug,
    image: null,
    createdAt: AT,
    updatedAt: AT,
  });
  const runtime = createRuntime({ ...ports, actor: { type: "user", id: "u1" } });
  return { ports, ops: runtime.ops };
}

describe("workspace.rename", () => {
  it("renames the workspace's row and returns it", async () => {
    const { ports, ops } = setup(null);
    const out = await ops.workspace.rename({ workspaceId: WS, name: "  Work  " });
    expect(out).toMatchObject({ id: WS, name: "Work", slug: null, role: "owner" });
    expect(ports.state.workspaces.get(WS)?.name).toBe("Work");
  });

  it("refuses a slug for a workspace that has none", async () => {
    const { ports, ops } = setup(null);
    await expect(ops.workspace.rename({ workspaceId: WS, slug: "work" })).rejects.toThrow(
      "Only a cloud workspace has a slug",
    );
    expect(ports.state.workspaces.get(WS)?.slug).toBeNull();
  });

  it("writes nothing when nothing changes", async () => {
    const { ports, ops } = setup("my-notes");
    await ops.workspace.rename({ workspaceId: WS, name: "My notes", slug: "my-notes" });
    expect(ports.state.workspaces.get(WS)?.updatedAt).toBe(AT);
  });

  it("fails for a workspace it does not know", async () => {
    const { ops } = setup(null);
    await expect(
      ops.workspace.rename({ workspaceId: "0190a000-0000-7000-8000-000000000002", name: "X" }),
    ).rejects.toThrow("not found");
  });
});
