import { describe, expect, test } from "bun:test";

import type { AgentsApi } from "@lydie/plugin-api/hosted";

import { startChat } from "./start-chat.ts";
import type { Started } from "./start-chat.ts";

function fakeAgents(failSends: number) {
  const created: string[] = [];
  const sent: string[] = [];
  let failures = failSends;
  const agents = {
    create: (agentId: string) => {
      const id = `chat-${created.length + 1}`;
      created.push(`${agentId}:${id}`);
      return Promise.resolve({ id });
    },
    send: ({ chatId }: { chatId: string }) => {
      if (failures-- > 0) return Promise.reject(new Error("agent not running"));
      sent.push(chatId);
      return Promise.resolve();
    },
  } as unknown as AgentsApi;
  return { agents, created, sent };
}

describe("starting a chat", () => {
  test("a retry after a failed send reuses the chat it made", async () => {
    const { agents, created, sent } = fakeAgents(1);
    let started: Started | null = null;
    const input = () => ({
      started,
      onCreated: (s: Started) => (started = s),
      agentId: "claude",
      options: {},
      text: "hello",
      mentions: [],
    });
    await expect(startChat(agents, input())).rejects.toThrow("agent not running");
    expect(await startChat(agents, input())).toBe("chat-1");
    expect(created).toEqual(["claude:chat-1"]);
    expect(sent).toEqual(["chat-1"]);
  });

  test("another agent gets a chat of its own", async () => {
    const { agents, created } = fakeAgents(0);
    await startChat(agents, {
      started: { agentId: "claude", chatId: "chat-0" },
      onCreated: () => {},
      agentId: "codex",
      options: {},
      text: "hi",
      mentions: [],
    });
    expect(created).toEqual(["codex:chat-1"]);
  });
});
