import { describe, expect, test } from "bun:test";

import { authorName } from "./format.ts";

describe("version labels", () => {
  test("name who changed the body", () => {
    expect(authorName("local")).toBe("You");
    expect(authorName("agent:claude:a1:local")).toBe("Claude");
    expect(authorName("system:file-bridge")).toBe("Another program");
  });
});
