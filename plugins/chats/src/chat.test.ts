import { describe, expect, it } from "bun:test";

import { chatIdOf, chatPath } from "./chat.ts";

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
