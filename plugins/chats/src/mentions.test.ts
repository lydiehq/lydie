import { describe, expect, it } from "bun:test";

import { insertMention, mentionQuery, mentionsIn, mentionText, rankMentions } from "./mentions.ts";
import type { MentionItem } from "./mentions.ts";

describe("the @ being typed", () => {
  it("is found at the caret, with what follows it", () => {
    expect(mentionQuery("summarise @Meet")).toEqual({ start: 10, query: "Meet" });
    expect(mentionQuery("@")).toEqual({ start: 0, query: "" });
    // Titles have spaces.
    expect(mentionQuery("see @Meeting no")).toEqual({ start: 4, query: "Meeting no" });
  });

  it("waits at a space, and is over once a mention is in place", () => {
    expect(mentionQuery("see @Meeting ")).toBeNull();
    const picked = [{ id: "p1", title: "Meeting notes" }];
    expect(mentionQuery("see @Meeting notes and", picked)).toBeNull();
    // Another one can still be started after it.
    expect(mentionQuery("see @Meeting notes and @Pl", picked)).toEqual({ start: 23, query: "Pl" });
  });

  it("is not an address, nor something on an earlier line", () => {
    expect(mentionQuery("mail lars@example")).toBeNull();
    expect(mentionQuery("@Plan\nand then")).toBeNull();
    expect(mentionQuery("no mention here")).toBeNull();
  });
});

describe("a mention in the message", () => {
  const page = { id: "p1", title: "Meeting notes" };
  const section = { id: "p2", title: "Plan", heading: "Budget" };

  it("reads as the page's title, or the title and the section", () => {
    expect(mentionText(page)).toBe("@Meeting notes");
    expect(mentionText(section)).toBe("@Plan#Budget");
  });

  it("takes the place of what was typed after @", () => {
    expect(insertMention("summarise @Meet please", 10, 15, page)).toEqual({
      text: "summarise @Meeting notes please",
      caret: 25,
    });
  });

  it("is kept only while it is still written there", () => {
    expect(mentionsIn("compare @Meeting notes with @Plan#Budget", [page, section, page])).toEqual([
      page,
      section,
    ]);
    expect(mentionsIn("compare @Meeting with the plan", [page, section])).toEqual([]);
  });
});

describe("what @ offers of the open pages", () => {
  const items: MentionItem[] = [
    { id: "p1", title: "Trip to Lisbon", level: 0, from: "open" },
    { id: "p1", title: "Trip to Lisbon", heading: "Day 1: Alfama", level: 2, from: "section" },
    { id: "p1", title: "Trip to Lisbon", heading: "Day 2: Belém", level: 2, from: "section" },
    { id: "p2", title: "Groceries", level: 0, from: "open" },
  ];

  it("is the pages with their sections, in order, before anything is typed", () => {
    expect(rankMentions(items, "")).toEqual(items);
  });

  it("is the sections and pages that match what was typed", () => {
    expect(rankMentions(items, "belem").map((i) => i.heading ?? i.title)).toEqual([]);
    expect(rankMentions(items, "day 2").map((i) => i.heading ?? i.title)).toEqual(["Day 2: Belém"]);
    expect(rankMentions(items, "groc").map((i) => i.heading ?? i.title)).toEqual(["Groceries"]);
  });
});
