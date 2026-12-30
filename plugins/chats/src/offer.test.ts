import { expect, test } from "bun:test";

import type { AgentInfo } from "@lydie/plugin-api/hosted";

import { chatsPlugin } from "./index.tsx";
import { offerFor } from "./Offer.tsx";
import { agentStatus } from "./SettingsPage.tsx";

const agent = (name: string, more: Partial<AgentInfo> = {}): AgentInfo => ({
  id: name.toLowerCase(),
  name,
  signIn: "Run it and sign in.",
  options: [],
  account: null,
  ...more,
});
const all = [agent("Claude Code"), agent("Codex"), agent("Gemini CLI")];

test("chats is off until turned on, and has a way in while it is off", () => {
  expect(chatsPlugin.optIn).toBe(true);
  expect(chatsPlugin.whenOff).toBeDefined();
});

test("the offer names the first agent found on this computer", () => {
  expect(offerFor(all, ["codex", "gemini cli"])?.title).toBe("Use Codex in Lydie");
  const claude = offerFor(all, ["claude code"]);
  expect(claude?.title).toBe("Use Claude in Lydie");
  expect(claude?.description).toContain("Claude Code is on this computer");
});

test("nothing is offered without an agent", () => {
  expect(offerFor(all, [])).toBeNull();
  expect(offerFor([], ["codex"])).toBeNull();
});

test("an agent's row says whether it is on this computer, then how it signs in", () => {
  const codex = agent("Codex");
  expect(agentStatus(codex, null)).toBe("Run it and sign in.");
  expect(agentStatus(codex, ["codex"])).toBe("On this computer. Run it and sign in.");
  expect(agentStatus(codex, [])).toBe("Not found on this computer.");
  expect(agentStatus(agent("Codex", { account: "Plus" }), ["codex"])).toBe(
    "On this computer. Signed in: Plus.",
  );
});
