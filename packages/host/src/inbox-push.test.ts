import { expect, test } from "bun:test";

import { uuid } from "@lydie/runtime";
import { createApiClient } from "@lydie/sync";

import { until } from "../test/until.ts";
import { createPush, pushTarget } from "./inbox-push.ts";
import type { NativePush } from "./inbox-push.ts";

type Server = "before" | "after" | "down";

function setup(server: Server) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const kept = new Map<string, string>();
  let userId = "u1";
  let permission: Awaited<ReturnType<NativePush["permission"]>> = "undetermined";
  let answers = true;
  let questions = 0;
  // Resolves before the server answers a request of this kind.
  const holds: Record<string, Promise<void>> = {};
  const api = createApiClient({
    baseUrl: "http://localhost:1",
    token: () => "token",
    async fetch(input, init) {
      const path = new URL(String(input)).pathname;
      calls.push({
        method: init?.method ?? "GET",
        path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      await holds[init?.method ?? "GET"];
      if (server === "down") throw new TypeError("Network down");
      // What a server without these routes says today.
      if (server === "before") {
        const error = { code: "not_found", message: "No such route" };
        return Response.json({ error }, { status: 404 });
      }
      return Response.json(init?.method === "GET" ? { devices: [] } : { ok: true });
    },
  });
  const launch = () =>
    createPush({
      session: { api, user: () => ({ id: userId, email: "a@example.com", name: "A" }) as never },
      kv: {
        get: async (key) => kept.get(key) ?? null,
        set: async (key, value) => void kept.set(key, value),
        delete: async (key) => void kept.delete(key),
      },
      native: {
        permission: async () => permission,
        async request() {
          questions++;
          permission = answers ? "granted" : "denied";
          return answers;
        },
        address: async () => ({
          platform: "ios",
          token: "abc",
          app: "co.lydie.app",
          environment: "production",
        }),
      },
      newId: uuid,
    });
  return {
    calls,
    holds,
    launch,
    questions: () => questions,
    refuse: () => (answers = false),
    signInAs: (id: string) => (userId = id),
  };
}

test("a server that sends none is found out, and the person is never asked", async () => {
  const { launch, calls, questions } = setup("before");
  const push = launch();
  await push.check();
  expect(push.state.get()).toBe("unsupported");
  await push.turnOn();
  // Again as the app comes to the front.
  await push.check();
  expect(questions()).toBe(0);
  expect(calls.map(({ method }) => method)).toEqual(["GET"]);
  const offline = setup("down").launch();
  await offline.check();
  expect(offline.state.get()).toBe("unknown");
});

test("it is off until turned on, then says its address at each start, and forgets it at the end", async () => {
  const { launch, calls, questions, signInAs } = setup("after");
  const push = launch();
  await push.check();
  expect([push.state.get(), questions()]).toEqual(["off", 0]);
  await push.turnOn();
  expect([push.state.get(), questions()]).toEqual(["on", 1]);
  const registered = calls.at(-1)!;
  expect(registered).toMatchObject({
    method: "PUT",
    body: { platform: "ios", token: "abc", app: "co.lydie.app", environment: "production" },
  });

  calls.length = 0;
  await launch().check();
  expect(calls.map(({ method, path }) => [method, path])).toEqual([
    ["GET", "/v1/account/push-devices"],
    ["PUT", registered.path],
  ]);

  // Someone else on this phone has not turned them on, whatever the system allows the app.
  signInAs("u2");
  const theirs = launch();
  await theirs.check();
  expect(theirs.state.get()).toBe("off");
  signInAs("u1");
  await push.turnOff();
  expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: registered.path });
  await launch().check();
  expect(calls.at(-1)!.method).toBe("GET");
});

test("a check that is under way when the person signs out does not turn it on again", async () => {
  for (const held of ["GET", "PUT"]) {
    const { launch, calls, holds } = setup("after");
    const push = launch();
    await push.turnOn();
    calls.length = 0;
    let answer = () => {};
    holds[held] = new Promise((resolve) => (answer = resolve));
    const checking = push.check();
    await until(() => calls.some(({ method }) => method === held), "the request");
    const leaving = push.turnOff();
    await new Promise((resolve) => setImmediate(resolve));
    answer();
    await Promise.all([checking, leaving]);
    expect(calls.map(({ method }) => method)).toEqual(
      held === "GET" ? ["GET", "DELETE"] : ["GET", "PUT", "DELETE"],
    );
    expect(push.state.get()).toBe("off");
  }
});

test("a refusal is told apart, since only the system's settings can change it", async () => {
  const { launch, refuse, calls } = setup("after");
  refuse();
  const push = launch();
  await push.check();
  await push.turnOn();
  expect(push.state.get()).toBe("denied");
  expect(calls.some(({ method }) => method === "PUT")).toBe(false);
});

test("a notification leads somewhere only when it says for whom and where", () => {
  const data = { userId: "u1", workspaceId: uuid(), documentId: uuid() };
  expect(pushTarget(data)).toEqual({ ...data, threadId: null });
  expect(pushTarget({ ...data, threadId: "../account" })).toEqual({ ...data, threadId: null });
  expect(pushTarget({ ...data, documentId: "../account" })).toBeNull();
  expect(pushTarget({ ...data, userId: undefined })).toBeNull();
  expect(pushTarget(null)).toBeNull();
});
