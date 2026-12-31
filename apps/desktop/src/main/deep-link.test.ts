import { expect, test } from "bun:test";

import { commandOf } from "./deep-link.ts";

test("a template's link opens its dialog, and no other link runs a command", () => {
  expect(commandOf("lydie://template/reading-list")).toBe("templates.add.reading-list");
  expect(commandOf("LYDIE://template/reading-list/")).toBe("templates.add.reading-list");
  for (const link of [
    "lydie://auth/callback?token=abc",
    "lydie://template",
    "lydie://template/a/b",
    "lydie://template/%2e%2e",
    "lydie://template/core.quit",
    "https://template/reading-list",
    "reading-list",
  ])
    expect(commandOf(link)).toBeNull();
});
