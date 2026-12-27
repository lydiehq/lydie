import { describe, expect, test } from "bun:test";

import { authReducer, initialAuth, secondFactorFailure } from "./auth-form.ts";
import type { AuthEvent, AuthState } from "./auth-form.ts";

const run = (events: AuthEvent[], from: AuthState = initialAuth()) =>
  events.reduce(authReducer, from);

describe("authReducer", () => {
  test("nothing switches mode or step while a sign-in is on its way", () => {
    const pending = run([{ type: "submit" }]);
    expect(run([{ type: "mode", mode: "sign-up" }], pending)).toBe(pending);
    expect(run([{ type: "forgot" }], pending)).toBe(pending);
    expect(run([{ type: "provider" }], pending)).toBe(pending);
    expect(run([{ type: "submit" }], pending)).toBe(pending);
  });

  test("waiting for the provider refuses a password sign-in", () => {
    const waiting = run([{ type: "provider" }]);
    expect(run([{ type: "submit" }], waiting)).toBe(waiting);
    expect(run([{ type: "two-factor" }], waiting)).toBe(waiting);
    expect(run([{ type: "failed", error: null }], waiting)).toEqual(initialAuth());
  });

  test("switching mode clears the error", () => {
    const failed = run([{ type: "submit" }, { type: "failed", error: "Wrong" }]);
    expect(failed).toMatchObject({ error: "Wrong", pending: null });
    expect(run([{ type: "mode", mode: "sign-up" }], failed)).toEqual(initialAuth("sign-up"));
    expect(run([{ type: "forgot" }, { type: "back" }], failed)).toEqual(initialAuth());
  });

  test("a failure can move to sign-in", () => {
    const state = run(
      [{ type: "submit" }, { type: "failed", error: "exists", mode: "sign-in" }],
      initialAuth("sign-up"),
    );
    expect(state).toEqual({ step: "credentials", mode: "sign-in", pending: null, error: "exists" });
  });

  test("two-step verification: code, switch method, expire back to the password", () => {
    const code = run([{ type: "submit" }, { type: "two-factor" }]);
    expect(code).toEqual({ step: "second-factor", method: "app", pending: false, error: null });
    expect(run([{ type: "method" }], code)).toMatchObject({ method: "backup" });
    const verifying = run([{ type: "submit" }], code);
    expect(run([{ type: "method" }], verifying)).toBe(verifying);
    expect(run([{ type: "expired", error: "Expired" }], verifying)).toEqual({
      ...initialAuth(),
      error: "Expired",
    });
  });
});

test("secondFactorFailure", () => {
  expect(secondFactorFailure({ code: "invalid_code", message: "x" })).toEqual({
    type: "failed",
    error: "That code is not right. Check the app and try again.",
  });
  expect(secondFactorFailure({ code: "TWO_FACTOR_COOKIE_EXPIRED", message: "x" }).type).toBe(
    "expired",
  );
  expect(secondFactorFailure({ message: "Network" })).toEqual({ type: "failed", error: "Network" });
});
