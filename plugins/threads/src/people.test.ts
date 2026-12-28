import { describe, expect, test } from "bun:test";

import type { Person } from "@lydie/plugin-api";

import { avatarOf } from "./people.ts";

const one = new Map<string, Person>([
  ["u1", { name: "Lars", email: null, image: "https://x/lars.png" }],
]);
const two = new Map<string, Person>([...one, ["u2", { name: "Maya", email: null, image: null }]]);

describe("avatarOf", () => {
  test("avatars are seeded as in the activity log", () => {
    expect(avatarOf("u1", one)).toEqual({
      kind: "person",
      seed: "u1",
      image: "https://x/lars.png",
    });
    expect(avatarOf("system:sync", one)).toEqual({ kind: "lydie" });
    // The person an agent worked for is a badge only where someone else could have asked.
    expect(avatarOf("agent:Claude-Code:a1:u1", one)).toEqual({
      kind: "agent",
      seed: "agent:claude-code",
      mark: "claude",
      behalf: null,
    });
    expect(avatarOf("agent:claude-code:a1:u1", two)).toMatchObject({
      behalf: { seed: "u1", image: "https://x/lars.png" },
    });
  });
});
