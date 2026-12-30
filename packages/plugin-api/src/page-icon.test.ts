import { describe, expect, test } from "bun:test";

import { isPageOptionKey, pageFullWidthOf, userPropertyEntries } from "./page-icon.tsx";

describe("page options", () => {
  test("are not the page's properties", () => {
    for (const key of ["icon", "cover", "cover-position", "full-width"])
      expect(isPageOptionKey(key)).toBe(true);
    expect(isPageOptionKey("Icon")).toBe(false);
    expect(
      userPropertyEntries({
        icon: "👋",
        status: "Done",
        cover: "blue",
        "cover-position": 30,
        "full-width": true,
        tags: ["a"],
      }),
    ).toEqual([
      ["status", "Done"],
      ["tags", ["a"]],
    ]);
    expect(userPropertyEntries(null)).toEqual([]);
  });
});

describe("full width", () => {
  test("on only when the property says so", () => {
    for (const value of [true, "true", "yes"])
      expect(pageFullWidthOf({ "full-width": value })).toBe(true);
    for (const value of [false, "false", "no", 1, null, undefined])
      expect(pageFullWidthOf({ "full-width": value })).toBe(false);
    expect(pageFullWidthOf(null)).toBe(false);
  });

  test("a collection's page is, unless the property says no", () => {
    expect(pageFullWidthOf(null, true)).toBe(true);
    expect(pageFullWidthOf({ "full-width": null }, true)).toBe(true);
    expect(pageFullWidthOf({ "full-width": true }, true)).toBe(true);
    for (const value of [false, "false", "no"])
      expect(pageFullWidthOf({ "full-width": value }, true)).toBe(false);
  });
});
