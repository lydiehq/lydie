import { describe, expect, test } from "bun:test";

import { createFakeCore } from "../test/fake-core.ts";
import { isApiError } from "./http.ts";
import { createSession } from "./session.ts";
import type { SecretStorage } from "./types.ts";

function memorySecrets(): SecretStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => void data.set(key, value),
    delete: async (key) => void data.delete(key),
  };
}

function setup() {
  const core = createFakeCore();
  core.passwords.set("ada@x.dev", "password1234");
  const secrets = memorySecrets();
  const session = createSession({ baseUrl: "http://core.test", secrets, fetch: core.fetch });
  return { core, secrets, session };
}

describe("password reset", () => {
  test("a known and an unknown address are answered alike; only the known one gets a link", async () => {
    const { core, session } = setup();
    expect(await session.requestPasswordReset("ada@x.dev")).toBeUndefined();
    expect(await session.requestPasswordReset("nobody@x.dev")).toBeUndefined();
    expect(core.resetMails.map((mail) => mail.email)).toEqual(["ada@x.dev"]);
  });

  test("the emailed token sets a new password once, and ends the old sessions", async () => {
    const { core, session } = setup();
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    await session.requestPasswordReset("ada@x.dev");
    const token = core.resetMails[0]!.token;

    await session.resetPassword({ token, newPassword: "a new password" });
    expect(core.sessions.has("token-ada@x.dev")).toBe(false);
    const old = await session
      .signIn({ email: "ada@x.dev", password: "password1234" })
      .catch((e: unknown) => e);
    expect(isApiError(old)).toBe(true);
    expect((await session.signIn({ email: "ada@x.dev", password: "a new password" })).email).toBe(
      "ada@x.dev",
    );

    const used = await session
      .resetPassword({ token, newPassword: "another one" })
      .catch((e: unknown) => e);
    expect(isApiError(used) && used.code).toBe("INVALID_TOKEN");
  });

  test("a reset needs no session and does not sign in", async () => {
    const { core, session } = setup();
    await session.requestPasswordReset("ada@x.dev");
    await session.resetPassword({
      token: core.resetMails[0]!.token,
      newPassword: "a new password",
    });
    expect(session.state.get().status).toBe("signed-out");
  });

  test("a short password is refused with the server's code", async () => {
    const { core, session } = setup();
    await session.requestPasswordReset("ada@x.dev");
    const short = await session
      .resetPassword({ token: core.resetMails[0]!.token, newPassword: "short" })
      .catch((e: unknown) => e);
    expect(isApiError(short) && short.code).toBe("PASSWORD_TOO_SHORT");
  });
});

describe("change password", () => {
  test("takes the current password and keeps the session", async () => {
    const { core, session } = setup();
    await session.signIn({ email: "ada@x.dev", password: "password1234" });

    const wrong = await session
      .changePassword({ currentPassword: "nope", newPassword: "a new password" })
      .catch((e: unknown) => e);
    expect(isApiError(wrong) && wrong.code).toBe("INVALID_PASSWORD");
    expect(session.state.get().status).toBe("signed-in");

    await session.changePassword({
      currentPassword: "password1234",
      newPassword: "a new password",
    });
    expect(core.passwords.get("ada@x.dev")).toBe("a new password");
    expect(session.token()).toBe("token-ada@x.dev");
    expect(session.state.get().status).toBe("signed-in");
  });

  test("signing out other devices takes over the new session the server makes", async () => {
    const { core, secrets, session } = setup();
    await session.signIn({ email: "ada@x.dev", password: "password1234" });
    core.sessions.set("token-other-device", "user-ada@x.dev");

    await session.changePassword({
      currentPassword: "password1234",
      newPassword: "a new password",
      signOutOthers: true,
    });
    expect(core.sessions.has("token-other-device")).toBe(false);
    expect(core.sessions.has("token-ada@x.dev")).toBe(false);
    const token = session.token()!;
    expect(core.sessions.get(token)).toBe("user-ada@x.dev");
    expect(session.state.get().status).toBe("signed-in");
    expect(JSON.parse(secrets.data.get("lydie.session:http://core.test")!).token).toBe(token);
  });

  test("needs a signed-in session", async () => {
    const { session } = setup();
    const signedOut = await session
      .changePassword({ currentPassword: "password1234", newPassword: "a new password" })
      .catch((e: unknown) => e);
    expect(isApiError(signedOut) && signedOut.kind).toBe("auth");
  });
});

describe("delete account", () => {
  test("a wrong password is refused with its reason; the right one deletes and signs out", async () => {
    const { core, secrets, session } = setup();
    await session.signIn({ email: "ada@x.dev", password: "password1234" });

    const wrong = await session.deleteAccount({ password: "nope" }).catch((e: unknown) => e);
    expect(isApiError(wrong) && wrong.code).toBe("invalid_password");
    const missing = await session.deleteAccount({}).catch((e: unknown) => e);
    expect(isApiError(missing) && missing.code).toBe("password_required");
    expect(session.state.get().status).toBe("signed-in");

    await session.deleteAccount({ password: "password1234" });
    expect(core.passwords.has("ada@x.dev")).toBe(false);
    expect(session.state.get().status).toBe("signed-out");
    expect(session.token()).toBeNull();
    expect([...secrets.data.values()].some((v) => v.includes("token-ada"))).toBe(false);
  });
});
