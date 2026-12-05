import { describe, expect, it } from "bun:test";

import { ACTIVITY_TYPES, isWorkspaceActivityType } from "@lydie/plugin-api";

import { appName, describeActor } from "./actors.ts";
import type { Person } from "./actors.ts";
import { describeActivity, formatRange, propertyList, sentenceText } from "./describe.ts";
import { activity } from "./fixtures.ts";

const text = (over: Parameters<typeof activity>[0]) =>
  sentenceText(describeActivity(activity(over)));

describe("describeActivity", () => {
  it("counts the pages inside", () => {
    expect(text({ type: "doc.deleted", data: { count: 4 } })).toBe(
      "deleted Roadmap and 3 pages inside it",
    );
    expect(text({ type: "doc.deleted", data: { count: 2 } })).toBe(
      "deleted Roadmap and 1 page inside it",
    );
    expect(text({ type: "doc.deleted", data: { count: 1 } })).toBe("deleted Roadmap");
    expect(text({ type: "doc.purged", data: { count: 3 } })).toBe(
      "permanently deleted Roadmap and 2 pages inside it",
    );
  });

  it("names changed properties, a few at most", () => {
    expect(propertyList(["a", "b", "c", "d"])).toBe("a, b, c, d");
    expect(propertyList(["a", "b", "c", "d", "e", "f"])).toBe("a, b, c and 3 more");
    expect(propertyList(["cover", "cover-position"])).toBe("the cover");
  });

  it("describes every change to the workspace in its own words", () => {
    for (const type of ACTIVITY_TYPES.filter(isWorkspaceActivityType)) {
      const sentence = text({ type, targetId: null, targetTitle: null, data: {} });
      expect(sentence).not.toBe("changed Untitled");
    }
  });

  it("names, never links, a workspace change's subject", () => {
    const parts = describeActivity(
      activity({
        type: "apiToken.created",
        targetId: null,
        data: { subject: { kind: "token", id: "k1", name: "CI" } },
      }),
    ).parts;
    expect(parts.some((p) => typeof p === "object" && p.kind === "target")).toBe(false);
  });

  it("reads an event type it does not know as a change", () => {
    expect(text({ type: "made.up" as never })).toBe("changed Roadmap");
  });

  it("calls a page without a title Untitled", () => {
    expect(text({ targetTitle: null })).toBe("created Untitled");
    expect(text({ targetTitle: "  " })).toBe("created Untitled");
  });

  it("links pages and databases but not files or purged pages", () => {
    const linkOf = (over: Parameters<typeof activity>[0]) =>
      describeActivity(activity(over)).parts.find(
        (p) => typeof p === "object" && p.kind === "target",
      );
    expect(linkOf({ type: "doc.bodyUpdated" })).toMatchObject({ link: true });
    expect(linkOf({ type: "doc.purged" })).toMatchObject({ link: false });
    expect(linkOf({ type: "attachment.created" })).toMatchObject({ link: false });
    expect(linkOf({ type: "database.changed" })).toMatchObject({ link: true });
    // A page shows its title now, except in the rename that is about its titles.
    expect(linkOf({ type: "doc.created" })).toMatchObject({ current: true });
    expect(linkOf({ type: "doc.renamed", data: { previousTitle: "A" } })).toMatchObject({
      current: false,
    });
  });

  it("gives a time range only to rows that span a while", () => {
    expect(describeActivity(activity({ type: "doc.bodyUpdated", count: 1 })).range).toBeNull();
    expect(
      describeActivity(
        activity({
          type: "doc.bodyUpdated",
          count: 14,
          firstAt: "2026-11-15T10:00:00.000Z",
          lastAt: "2026-11-15T10:00:30.000Z",
        }),
      ).range,
    ).toBeNull();
    expect(
      describeActivity(
        activity({
          type: "doc.bodyUpdated",
          count: 14,
          firstAt: "2026-11-15T10:02:00.000Z",
          lastAt: "2026-11-15T10:40:00.000Z",
        }),
      ).range,
    ).toEqual({ from: "2026-11-15T10:02:00.000Z", to: "2026-11-15T10:40:00.000Z" });
    expect(formatRange("2026-11-15T10:02:00.000Z", "2026-11-15T10:40:00.000Z")).toMatch(
      /\d.*–.*\d/,
    );
  });
});

describe("describeActor", () => {
  const members = new Map<string, Person>([
    ["u1", { name: "Maya", email: "maya@example.com", image: null }],
    ["u2", { name: null, email: "sam@example.com", image: "https://x/y.png" }],
  ]);

  it("names people, agents and the system", () => {
    expect(describeActor({ type: "user", id: "local" }, new Map(), true).name).toBe("You");
    expect(describeActor({ type: "user", id: "u1" }, members, false).name).toBe("Maya");
    expect(describeActor({ type: "user", id: "u2" }, members, false)).toMatchObject({
      name: "sam@example.com",
      image: "https://x/y.png",
    });
    expect(describeActor({ type: "user", id: "gone" }, members, false).name).toBe(
      "A former member",
    );
    const agent = describeActor(
      { type: "agent", app: "claude-code", id: "s1", onBehalfOf: "u1" },
      members,
      false,
    );
    expect(agent).toMatchObject({
      name: "Claude Code",
      onBehalfOf: "Maya",
      behalf: { userId: "u1" },
      key: "agent:claude-code",
    });
    // Alone in the workspace: who asked goes without saying.
    expect(
      describeActor(
        { type: "agent", app: "cursor", id: "s1", onBehalfOf: "local" },
        new Map(),
        true,
      ).onBehalfOf,
    ).toBeNull();
    expect(describeActor({ type: "system", id: "file-bridge" }, members, true).name).toBe(
      "File sync",
    );
  });

  it("turns client names into app names", () => {
    expect(appName("claude-code")).toBe("Claude Code");
    expect(appName("my_tool")).toBe("My Tool");
    expect(appName("api-token")).toBe("API token");
    expect(appName("")).toBe("An agent");
  });
});
