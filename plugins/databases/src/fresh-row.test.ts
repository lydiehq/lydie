import { expect, test } from "bun:test";

import type { ViewRow } from "@lydie/plugin-api/databases";

import { freshDelay, isFreshAgentRow } from "./fresh-row.ts";

const CLAUDE = "agent:claude-ai:grant-1:maya";
const T0 = Date.parse("2026-11-19T10:00:00.000Z");

const row = (over: Partial<ViewRow>): ViewRow => ({
  id: "r",
  title: "Row",
  sortKey: "a",
  properties: {},
  createdAt: new Date(T0).toISOString(),
  updatedAt: new Date(T0).toISOString(),
  createdBy: "maya",
  updatedBy: "maya",
  group: null,
  subGroup: null,
  computed: {},
  ...over,
});

test("a page is fresh only when an agent made it moments ago", () => {
  const made = row({ createdBy: CLAUDE });
  expect(isFreshAgentRow(made, T0 + 2000)).toBe(true);
  expect(isFreshAgentRow(made, T0 + 60_000)).toBe(false);
  expect(isFreshAgentRow(row({}), T0 + 2000)).toBe(false);
  // Edited by an agent, made by a person.
  expect(isFreshAgentRow(row({ updatedBy: CLAUDE }), T0 + 2000)).toBe(false);
});

test("pages an agent adds together land one after another; a later batch starts over", () => {
  const t = 1_000_000;
  expect([freshDelay(t), freshDelay(t + 5), freshDelay(t + 9)]).toEqual([0, 70, 140]);
  // Rows keep joining the wave while they keep coming.
  expect(freshDelay(t + 300)).toBe(210);
  // After a pause, the next page is the first of a new wave.
  expect(freshDelay(t + 2000)).toBe(0);
  // However many arrive, none waits for ever.
  let last = 0;
  for (let i = 0; i < 100; i++) last = freshDelay(t + 2001);
  expect(last).toBe(2400);
});
