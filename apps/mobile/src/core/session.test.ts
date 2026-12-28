import { expect, test } from "bun:test";

import { redirectSystemPath } from "../app/+native-intent";
import { cloudUrl } from "./session";

test("a sign-in link opened from outside the app goes nowhere, and a page's link still opens", () => {
  const link = "lydie://auth/callback?login=theirs&login_state=x";
  expect(redirectSystemPath({ path: link, initial: false })).toBeNull();
  expect(redirectSystemPath({ path: link, initial: true })).toBe("/");
  expect(redirectSystemPath({ path: "lydie://d/abc", initial: false })).toBe("lydie://d/abc");
});

test("a release build takes an https address only, unless it runs the probe", () => {
  // As in a release build, there is no `__DEV__` here.
  const probe = process.env.EXPO_PUBLIC_CLOUD_PROBE;
  try {
    delete process.env.EXPO_PUBLIC_CLOUD_PROBE;
    expect(cloudUrl("http://localhost:4100")).toBeNull();
    expect(cloudUrl("http://192.168.1.20:4100")).toBeNull();
    expect(cloudUrl("https://api.example.com/")).toBe("https://api.example.com");
    process.env.EXPO_PUBLIC_CLOUD_PROBE = "1";
    expect(cloudUrl("http://localhost:4100")).toBe("http://localhost:4100");
  } finally {
    if (probe === undefined) delete process.env.EXPO_PUBLIC_CLOUD_PROBE;
    else process.env.EXPO_PUBLIC_CLOUD_PROBE = probe;
  }
});
