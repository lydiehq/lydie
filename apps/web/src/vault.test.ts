import { expect, test } from "bun:test";

import type { McpStatus } from "@lydie/bridge-fs/service";
import type { ServiceChannel } from "@lydie/platform";

import { createVaultApi } from "./vault.ts";

const running = (url: string) =>
  ({ running: true, url, tokenPath: null, error: null }) as unknown as McpStatus;

test("a status pushed while the first answer is on its way is kept", async () => {
  let push = (_: unknown) => {};
  let answer = (_: unknown) => {};
  const channel: ServiceChannel = {
    request(_service, method) {
      if (method === "status") return Promise.resolve({ folder: "/notes" });
      if (method === "mcpStatus") return new Promise((resolve) => (answer = resolve));
      return Promise.reject(new Error("unknown method"));
    },
    subscribe(_service, stream, _params, listener) {
      if (stream === "mcp") push = listener;
      return () => {};
    },
  };
  const api = await createVaultApi(channel);
  push(running("http://127.0.0.1:2"));
  answer(running("http://127.0.0.1:1"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(api?.mcp?.status.get().url).toBe("http://127.0.0.1:2");
});
