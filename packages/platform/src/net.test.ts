import { describe, expect, test } from "bun:test";

import { isPrivateAddress, isPublicHttpsUrl } from "./net.ts";

describe("isPublicHttpsUrl", () => {
  test("allows https addresses on the internet", () => {
    expect(isPublicHttpsUrl("https://letterboxd.com/dave/rss/")).toBe(true);
    expect(isPublicHttpsUrl("https://8.8.8.8/feed")).toBe(true);
  });

  test("refuses other schemes, credentials, this computer and the local network", () => {
    for (const url of [
      "http://letterboxd.com/dave/rss/",
      "file:///etc/passwd",
      "https://user:pw@example.com/",
      "https://localhost/",
      "https://app.localhost/",
      "https://printer.local/",
      "https://intranet/",
      "https://127.0.0.1/",
      "https://10.0.0.8/",
      "https://172.20.1.1/",
      "https://192.168.1.1/",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/",
      "https://[fd00::1]/",
      "https://[::ffff:127.0.0.1]/",
      "not a url",
    ]) {
      expect(isPublicHttpsUrl(url)).toBe(false);
    }
  });
});

test("isPrivateAddress leaves public addresses alone", () => {
  expect(isPrivateAddress("1.1.1.1")).toBe(false);
  expect(isPrivateAddress("2606:4700::1111")).toBe(false);
  expect(isPrivateAddress("example.com")).toBe(false);
});
