import { describe, expect, test } from "bun:test";

import { newPasswordProblem, resetFailure } from "./password.ts";
import { routeOf } from "./routes.ts";

describe("password reset page", () => {
  test("is its own route, outside the workspace", () => {
    expect(routeOf("/reset-password")).toBe("reset-password");
    expect(routeOf("/reset-password/")).toBe("reset-password");
    expect(routeOf("/reset-password/x")).toBe("workspace");
  });

  test("a new password follows the sign-up rule and must be typed the same twice", () => {
    expect(newPasswordProblem("short", "")).toContain("at least 8");
    expect(newPasswordProblem("x".repeat(129), "")).toContain("at most 128");
    expect(newPasswordProblem("long enough", "")).toBeNull();
    expect(newPasswordProblem("long enough", "long enougH")).toContain("not the same");
    expect(newPasswordProblem("long enough", "long enough")).toBeNull();
  });

  test("a used or expired link is spent; other failures can be fixed and tried again", () => {
    const failure = (code: string, kind = "client") =>
      Object.assign(new Error(code), { code, kind });
    expect(resetFailure(failure("INVALID_TOKEN")).linkSpent).toBe(true);
    expect(resetFailure(failure("PASSWORD_TOO_SHORT"))).toEqual({
      linkSpent: false,
      message: "Use at least 8 characters.",
    });
    expect(resetFailure(failure("rate_limited", "server")).message).toContain("Too many");
    expect(resetFailure(failure("network", "network")).message).toContain("cannot reach");
  });
});
