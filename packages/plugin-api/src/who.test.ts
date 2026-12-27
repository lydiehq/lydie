import { describe, expect, it } from "bun:test";

import type { Actor } from "@lydie/contract";

import { whoIs } from "./who.ts";

const you: Actor = { type: "user", id: "local" };
const claude: Actor = { type: "agent", app: "claude-code", id: "s1", onBehalfOf: "maya" };
const sync: Actor = { type: "system", id: "file-bridge" };

describe("whoIs", () => {
  const people = new Map([
    ["maya", { name: "Maya Lindqvist", email: "maya@example.com", image: null }],
    ["jonas", { name: null, email: "jonas@example.com", image: "https://x/j.png" }],
  ]);

  it("names an agent by its app, and whom it worked for when several could have asked", () => {
    expect(whoIs(claude, people, "jonas")).toEqual({
      name: "Claude Code",
      forName: "Maya Lindqvist",
      avatar: {
        kind: "agent",
        seed: "agent:claude-code",
        mark: "claude",
        behalf: { seed: "maya", image: null },
      },
    });
    expect(whoIs(claude, people, "maya").forName).toBe("you");
    expect(whoIs(claude, new Map(), "local")).toMatchObject({
      forName: null,
      avatar: { behalf: null },
    });
  });

  it("calls you You, others by name or email, and the system by what it is", () => {
    expect(whoIs({ type: "user", id: "maya" }, people, "maya").name).toBe("You");
    expect(whoIs({ type: "user", id: "jonas" }, people, "maya")).toMatchObject({
      name: "jonas@example.com",
      avatar: { kind: "person", seed: "jonas", image: "https://x/j.png" },
    });
    expect(whoIs({ type: "user", id: "gone" }, people, "maya").name).toBe("A former member");
    expect(whoIs(you, new Map(), "local").name).toBe("You");
    expect(whoIs(sync, people, "maya")).toEqual({
      name: "File sync",
      forName: null,
      avatar: { kind: "lydie" },
    });
  });
});
