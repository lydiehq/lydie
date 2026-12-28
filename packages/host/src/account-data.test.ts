import { afterEach, expect, test } from "bun:test";

import { uuid } from "@lydie/runtime";
import { createSignedOutUsers } from "@lydie/sync";

import { createPhone } from "../test/phone.ts";
import type { Phone } from "../test/phone.ts";
import { confirmationFor, deleteAccount, deletionFailure } from "./account-data.ts";
import type { Proof } from "./account-data.ts";
import { assembleCore } from "./core-host.ts";
import { forgetSignedOut } from "./hosted-workspace.ts";
import { createPage } from "./pages.ts";
import { ProviderSignInError } from "./session.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

type Answer = { status: number; body: unknown };

// A signed-in phone with a page that was never sent, and a server that gives `answer` to a deletion.
async function phoneWithUnsentPage(answer: Answer) {
  const asked: { path: string; body: unknown; client: string | null }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const body: unknown = await request.json().catch(() => null);
      asked.push({ path: pathname, body, client: request.headers.get("lydie-client") });
      return Response.json(answer.body, { status: answer.status });
    },
  });
  cleanups.push(() => server.stop(true));
  const baseUrl = `http://localhost:${server.port}`;
  const phone: Phone = createPhone(baseUrl);
  cleanups.push(() => phone.dispose());
  const user = { id: "u1", email: "maya@example.com", name: "Maya" };
  await phone.kv.set(`lydie.session:${baseUrl}`, JSON.stringify({ token: "token", user }));
  const session = phone.launch();
  await session.load();
  const hosted = await phone.openWorkspace(session, uuid());
  const core = await assembleCore(hosted, hosted);
  await createPage(core).created;
  const remove = (confirm: () => Promise<Proof | null>, code?: string) =>
    deleteAccount({
      session,
      kv: phone.kv,
      confirm,
      ...(code === undefined ? {} : { code }),
      leave: async () => {
        await core.close();
        await forgetSignedOut({ session, kv: phone.kv, copies: phone.copies });
      },
    });
  return { phone, session, asked, remove };
}

test("a deleted account leaves nothing on the phone, unsent changes included", async () => {
  const { phone, session, asked, remove } = await phoneWithUnsentPage({
    status: 200,
    body: { ok: true },
  });
  expect(await remove(async () => ({ appleAuthorizationCode: "from-apple" }), " 123 456 ")).toBe(
    true,
  );
  expect(asked).toEqual([
    {
      path: "/v1/account/delete",
      body: { appleAuthorizationCode: "from-apple", code: "123456" },
      client: "mobile/0.1.0",
    },
  ]);
  expect(session.state.get().status).toBe("signed-out");
  expect(await phone.copies.list()).toEqual([]);
  expect(phone.keychain.size).toBe(0);
});

test("nothing changes here when the person turns back, the server refuses or nobody answers", async () => {
  const refusal = {
    error: { code: "forbidden", message: "No", details: { reason: "invalid_password" } },
  };
  const { phone, session, asked, remove } = await phoneWithUnsentPage({
    status: 403,
    body: refusal,
  });
  const failure = (run: Promise<unknown>) => run.then(() => null, deletionFailure);

  expect(await remove(async () => null)).toBe(false);
  expect(asked).toEqual([]);
  expect(await failure(remove(async () => ({ password: "wrong" })))).toBe(
    "That password is not right.",
  );
  expect(
    await failure(remove(() => Promise.reject(new ProviderSignInError("failed", "Apple")))),
  ).toBe("Signing in with Apple did not work. Try again.");
  phone.online = false;
  expect(await failure(remove(async () => ({ password: "right" })))).toContain(
    "may or may not have been deleted",
  );

  expect(session.state.get().status).toBe("signed-in");
  expect(await phone.copies.list()).toEqual(["u1"]);
  expect(await createSignedOutUsers(phone.kv).list()).toEqual([]);
});

test("workspaces with other members are named in the refusal", async () => {
  const message = "You own a workspace with other members: “Garden”";
  const { remove } = await phoneWithUnsentPage({
    status: 409,
    body: { error: { code: "conflict", message } },
  });
  expect(await remove(async () => ({})).then(() => null, deletionFailure)).toStartWith(
    `${message}. Transfer ownership`,
  );
});

test("a password confirms first, then Apple where the phone has it, then Google", () => {
  expect(confirmationFor(["credential", "apple"], true)).toBe("password");
  expect(confirmationFor(["google", "apple"], true)).toBe("apple");
  expect(confirmationFor(["google", "apple"], false)).toBe("google");
  expect(confirmationFor(["apple"], false)).toBeNull();
});
