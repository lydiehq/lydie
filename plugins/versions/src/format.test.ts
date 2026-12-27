import { describe, expect, test } from "bun:test";

import { authorName } from "./format.ts";

describe("version labels", () => {
  test("name who changed the body", () => {
    const none = new Map();
    expect(authorName("local", none, "local")).toBe("You");
    expect(authorName("agent:claude-code:a1:local", none, "local")).toBe("Claude Code");
    expect(authorName("system:file-bridge", none, "local")).toBe("File sync");
  });

  test("another member of a hosted workspace is named, not you", () => {
    const people = new Map([
      ["u1", { name: "Maya", email: "maya@example.com", image: null }],
      ["u2", { name: "Sam", email: "sam@example.com", image: null }],
    ]);
    expect(authorName("u2", people, "u1")).toBe("Sam");
    expect(authorName("u1", people, "u1")).toBe("You");
  });
});
