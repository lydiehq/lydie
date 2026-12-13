import { describe, expect, test } from "bun:test";

import { flatpakAppId } from "./flatpak.ts";

describe("flatpakAppId", () => {
  test("the app id inside a sandbox", () => {
    expect(flatpakAppId({ FLATPAK_ID: "co.lydie.Lydie" }, true)).toBe("co.lydie.Lydie");
  });

  test("an inherited FLATPAK_ID outside a sandbox does not count", () => {
    expect(flatpakAppId({ FLATPAK_ID: "org.gnome.Ptyxis" }, false)).toBeNull();
  });

  test("not in a sandbox", () => {
    expect(flatpakAppId({}, false)).toBeNull();
  });
});
