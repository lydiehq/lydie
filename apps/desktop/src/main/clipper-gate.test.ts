import { describe, expect, test } from "bun:test";

import type { SessionState } from "@lydie/sync";

import { clipperAccess, followAdmin } from "./clipper-gate.ts";
import { until } from "./test-wait.ts";

describe("where the clipper runs", () => {
  const packaged = { packaged: true, flatpak: false, testHosts: false, env: {} };
  const unpackaged = { ...packaged, packaged: false };

  test("the installed app: for admins, and LYDIE_CLIPPER does not open it to others", () => {
    expect(clipperAccess(packaged)).toBe("admins");
    expect(clipperAccess({ ...packaged, env: { LYDIE_CLIPPER: "1" } })).toBe("admins");
  });

  test("not in a Flatpak, nor a packaged test run with a profile of its own", () => {
    expect(clipperAccess({ ...packaged, flatpak: true })).toBe("off");
    expect(clipperAccess({ ...packaged, env: { LYDIE_USER_DATA: "/tmp/profile" } })).toBe("off");
  });

  test("unpackaged: only into the folders a test names, where LYDIE_CLIPPER opens it", () => {
    const env = { LYDIE_USER_DATA: "/tmp/profile", LYDIE_CLIPPER: "1" };
    expect(clipperAccess({ ...unpackaged, env })).toBe("off");
    expect(clipperAccess({ ...unpackaged, testHosts: true, env })).toBe("always");
    expect(clipperAccess({ ...unpackaged, testHosts: true })).toBe("admins");
  });
});

const user = { id: "u1", email: "u@example.com", name: "U", image: null };
const signedOut: SessionState = { status: "signed-out" };
const admin: SessionState = { status: "signed-in", user: { ...user, admin: true }, token: "t" };
const member: SessionState = { status: "signed-in", user: { ...user, admin: false }, token: "t" };
const expired: SessionState = { status: "expired", user: { ...user, admin: true } };

function account(initial: SessionState) {
  let value = initial;
  const listeners = new Set<(state: SessionState) => void>();
  return {
    get: () => value,
    subscribe: (listener: (state: SessionState) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    set(next: SessionState) {
      value = next;
      for (const listener of listeners) listener(next);
    },
  };
}

function follow(session: ReturnType<typeof account>, ready: Promise<unknown> = Promise.resolve()) {
  const calls: string[] = [];
  const errors: unknown[] = [];
  let hold: Promise<void> | null = null;
  const step = (name: string) => async () => {
    calls.push(name);
    await hold;
    calls.push(`${name} done`);
  };
  const gate = followAdmin({
    access: "admins",
    session,
    ready,
    on: step("on"),
    off: step("off"),
    onError: (error) => errors.push(error),
  });
  return { gate, calls, holdOn: (promise: Promise<void> | null) => (hold = promise) };
}

describe("following the account", () => {
  test.each([
    ["an admin", admin, "on"],
    ["someone else", member, "off"],
    ["nobody", signedOut, "off"],
    ["an admin whose session expired", expired, "off"],
  ])("started signed in as %s", async (_, state, expected) => {
    const { calls } = follow(account(state));
    await until(() => calls.length === 2);
    expect(calls).toEqual([expected, `${expected} done`]);
  });

  test("nothing is turned off while the stored session is still loading", async () => {
    const session = account(signedOut);
    let loaded = () => {};
    const { gate, calls } = follow(session, new Promise<void>((resolve) => (loaded = resolve)));
    session.set(admin);
    loaded();
    await until(() => calls.length === 2);
    await gate.close();
    expect(calls).toEqual(["on", "on done"]);
  });

  test("signing in, the server taking the flag away, and signing out", async () => {
    const session = account(signedOut);
    const { calls } = follow(session);
    await until(() => calls.length === 2);
    session.set(admin);
    await until(() => calls.length === 4);
    session.set(member);
    await until(() => calls.length === 6);
    session.set(signedOut);
    session.set(admin);
    await until(() => calls.length === 8);
    expect(calls.filter((call) => !call.endsWith("done"))).toEqual(["off", "on", "off", "on"]);
  });

  test("a sign-out while it is being turned on turns it off after, not during", async () => {
    const session = account(admin);
    const { calls, holdOn } = follow(session);
    let release = () => {};
    holdOn(new Promise<void>((resolve) => (release = resolve)));
    await until(() => calls.length === 1);
    session.set(signedOut);
    release();
    await until(() => calls.length === 4);
    expect(calls).toEqual(["on", "on done", "off", "off done"]);
  });

  test("quitting leaves it on: the relay starts the app again", async () => {
    const session = account(admin);
    const { gate, calls } = follow(session);
    await until(() => calls.length === 2);
    await gate.close();
    session.set(signedOut);
    await gate.close();
    expect(calls).toEqual(["on", "on done"]);
  });

  test("a failed start is reported, and signing out still turns it off", async () => {
    const session = account(admin);
    const errors: unknown[] = [];
    let offs = 0;
    followAdmin({
      access: "admins",
      session,
      ready: Promise.resolve(),
      on: () => Promise.reject(new Error("no socket")),
      off: async () => void offs++,
      onError: (error) => errors.push(error),
    });
    await until(() => errors.length === 1);
    session.set(signedOut);
    await until(() => offs === 1);
  });
});
