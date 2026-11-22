import { describe, expect, it } from "bun:test";

import { chatAgentOf, chatTitle } from "./chat.ts";

describe("chatAgentOf", () => {
  it("reads the agent from the page's properties", () => {
    expect(chatAgentOf({ chat: "claude-code" })).toBe("claude-code");
    expect(chatAgentOf({ chat: " codex " })).toBe("codex");
  });

  it("is null for a page that is not a chat", () => {
    expect(chatAgentOf({})).toBeNull();
    expect(chatAgentOf(null)).toBeNull();
    expect(chatAgentOf({ chat: true })).toBeNull();
    expect(chatAgentOf({ chat: "" })).toBeNull();
  });
});

describe("chatTitle", () => {
  it("is the first line of the message", () => {
    expect(chatTitle("Plan the trip\n\nWe leave on Friday.")).toBe("Plan the trip");
  });

  it("cuts a long line at a word", () => {
    const title = chatTitle(
      "Go through every meeting note from this quarter and list what we still owe people",
    );
    expect(title).toBe("Go through every meeting note from this quarter and list…");
  });

  it("leaves out what a title cannot keep", () => {
    expect(chatTitle("Fix [[Roadmap]] links / headings #1")).toBe("Fix Roadmap links headings 1");
    expect(chatTitle("  \n")).toBe("New chat");
  });
});
