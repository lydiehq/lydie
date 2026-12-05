import { describe, expect, test } from "bun:test";

import { newPasswordProblem, passwordMessage, RESET_SENT } from "./format.ts";

describe("passwords", () => {
  test("a new password follows the sign-up rule and must be typed the same twice", () => {
    expect(newPasswordProblem("short", "short")).toBe("Use at least 8 characters.");
    expect(newPasswordProblem("x".repeat(129), "")).toBe("Use at most 128 characters.");
    expect(newPasswordProblem("long enough", "")).toBeNull();
    expect(newPasswordProblem("long enough", "long enough!")).toBe(
      "The two passwords are not the same.",
    );
    expect(newPasswordProblem("long enough", "long enough")).toBeNull();
  });

  test("changing it fails in plain words", () => {
    const failure = (code: string) => Object.assign(new Error(code), { code });
    expect(passwordMessage(failure("INVALID_PASSWORD"))).toBe(
      "That current password is not right.",
    );
    expect(passwordMessage(failure("PASSWORD_TOO_SHORT"))).toContain("at least 8");
    expect(passwordMessage(failure("rate_limited"))).toContain("Too many attempts");
  });

  test("a reset request says the same whether or not there is an account", () => {
    expect(RESET_SENT).toStartWith("If there's an account for that address");
  });
});
