import { describe, expect, it } from "bun:test";

import { defineOperation, REDACTED, WorkspaceId } from "@lydie/contract";
import { z } from "zod";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const SECRET = "ghp_secret_value_4711";

const connect = defineOperation({
  id: "test.connect",
  summary: "Connect",
  input: z.object({ workspaceId: WorkspaceId, name: z.string(), token: z.string() }),
  output: z.object({ ok: z.boolean() }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: false,
  undo: { none: "test" },
  secrets: ["token"],
});

describe("secret input keys", () => {
  it("never reach the history journal; the upload queue keeps them for the server", async () => {
    const ports = createMemoryPorts();
    let seen: unknown;
    const runtime = createRuntime({
      ...ports,
      actor: { type: "user", id: "u1" },
      registry: { "test.connect": connect },
      handlers: {
        "test.connect": async (_ctx, input) => {
          seen = input.token;
          return { ok: true };
        },
      },
    });
    await runtime.execute("test.connect", { workspaceId: "ws1", name: "Blog", token: SECRET });

    expect(seen).toBe(SECRET);
    expect(ports.state.history).toHaveLength(1);
    expect(ports.state.history[0]!.input).toEqual({
      workspaceId: "ws1",
      name: "Blog",
      token: REDACTED,
    });
    expect(JSON.stringify(ports.state.history)).not.toContain(SECRET);
    // An uploaded operation is replayed on the server, so the queue holds the real input; the
    // server redacts it before it writes its own log.
    expect(ports.state.oplog[0]!.input).toMatchObject({ token: SECRET });
  });
});
