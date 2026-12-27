import { expect, test } from "bun:test";

import { updateLink } from "./update-link";

test("the update button opens the page the build names, over https only, or the system's store", () => {
  const page = "https://testflight.apple.com/join/abc";
  expect(updateLink(page, "ios")).toBe(page);
  expect(updateLink("http://example.com", "ios")).toBe("itms-beta://");
  expect(updateLink(undefined, "ios")).toBe("itms-beta://");
  expect(updateLink("", "android")).toBe("market://details?id=co.lydie.app");
});
