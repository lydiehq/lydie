import { describe, expect, it } from "bun:test";

import { chatIdOf, chatMarkdown, chatPath } from "./chat.ts";

describe("chat paths", () => {
  const id = "01a20519-62f0-70b6-9fd3-549920864b73";

  it("round-trip a chat's id", () => {
    expect(chatPath(id)).toBe(`/chats/${id}`);
    expect(chatIdOf(chatPath(id))).toBe(id);
  });

  it("are not pages, nor the tab of a page being written", () => {
    expect(chatIdOf(`/d/${id}`)).toBeNull();
    expect(chatIdOf(`/chats/writing/${id}/t1`)).toBeNull();
    expect(chatIdOf(null)).toBeNull();
  });
});

describe("chatMarkdown", () => {
  it("quotes the person and leaves the agent's Markdown as it is", () => {
    const markdown = chatMarkdown([
      { id: "1", role: "user", text: "Plan the trip\n\nThree days.", at: 1 },
      { id: "2", role: "agent", text: "## Day 1\n\n- Tram 28\n", at: 2 },
      { id: "3", role: "agent", text: "  ", at: 3 },
      { id: "4", role: "user", text: "Thanks", at: 4 },
    ]);
    expect(markdown).toBe("> Plan the trip\n>\n> Three days.\n\n## Day 1\n\n- Tram 28\n\n> Thanks");
  });
});
