import { afterEach, expect, test } from "bun:test";

import type { HistorySession } from "@lydie/plugin-api";
import type { ViewRow } from "@lydie/plugin-api/databases";

import {
  agentSignals,
  isFreshAgentRow,
  newer,
  newestAgentStamp,
  phaseOf,
  rowStamps,
  runFor,
  SHOWN_MS,
  WORKING_MS,
} from "./agent-run.ts";

const CLAUDE = "agent:claude-ai:grant-1:maya";
const T0 = Date.parse("2026-11-19T10:00:00.000Z");
const iso = (offset: number) => new Date(T0 + offset).toISOString();

const row = (over: Partial<ViewRow>): ViewRow => ({
  id: "r",
  title: "Row",
  sortKey: "a",
  properties: {},
  createdAt: iso(0),
  updatedAt: iso(0),
  createdBy: "maya",
  updatedBy: "maya",
  group: null,
  subGroup: null,
  computed: {},
  ...over,
});

const session = (over: Partial<HistorySession>): HistorySession => ({
  sessionId: "mcp:grant-1:1",
  actor: { type: "agent", app: "claude-ai", id: "grant-1", onBehalfOf: "maya" },
  workspaceId: null,
  firstAt: iso(0),
  lastAt: iso(1000),
  count: 5,
  undoneCount: 0,
  ...over,
});

afterEach(() => agentSignals.clear());

test("the signal is the newest stamp an agent left; people's are ignored", () => {
  const rows = [
    row({ updatedAt: iso(9000) }),
    row({ createdBy: CLAUDE, createdAt: iso(2000), updatedBy: CLAUDE, updatedAt: iso(3000) }),
    row({ createdBy: CLAUDE, createdAt: iso(1000) }),
  ];
  expect(newestAgentStamp(rowStamps(rows))).toEqual({ ref: CLAUDE, at: T0 + 3000 });
  expect(newestAgentStamp(rowStamps([row({})]))).toBeNull();
});

test("working, then done, then gone; dismissed until the agent changes something again", () => {
  const signal = { ref: CLAUDE, at: T0 };
  expect(phaseOf(signal, 0, T0 + 1000)).toBe("working");
  expect(phaseOf(signal, 0, T0 + WORKING_MS)).toBe("done");
  expect(phaseOf(signal, 0, T0 + SHOWN_MS)).toBeNull();
  expect(phaseOf(signal, T0, T0 + 1000)).toBeNull();
  expect(phaseOf({ ref: CLAUDE, at: T0 + 5000 }, T0, T0 + 6000)).toBe("working");
  expect(phaseOf(null, 0, T0)).toBeNull();
});

test("the run to undo is my agent's newest session with something left", () => {
  const signal = { ref: CLAUDE, at: T0 };
  const sessions = [
    session({ sessionId: "old", lastAt: iso(-5000) }),
    session({ sessionId: "new", count: 7, undoneCount: 2 }),
    session({ sessionId: "undone", lastAt: iso(9000), undoneCount: 5 }),
    session({
      sessionId: "other-agent",
      lastAt: iso(9000),
      actor: { type: "agent", app: "cursor", id: "grant-2", onBehalfOf: "maya" },
    }),
  ];
  expect(runFor(sessions, signal, "maya")).toEqual({ sessionId: "new", left: 5 });
  expect(runFor(sessions, signal, "noor")).toBeNull();
});

test("a page is fresh only when an agent made it moments ago", () => {
  const made = row({ createdBy: CLAUDE, createdAt: iso(0) });
  expect(isFreshAgentRow(made, T0 + 2000)).toBe(true);
  expect(isFreshAgentRow(made, T0 + 60_000)).toBe(false);
  expect(isFreshAgentRow(row({ createdAt: iso(0) }), T0 + 2000)).toBe(false);
  // Edited by an agent, made by a person long ago.
  expect(isFreshAgentRow(row({ updatedBy: CLAUDE, updatedAt: iso(0) }), T0 + 2000)).toBe(false);
});

test("views report signals; the store keeps the newest and tells listeners once", () => {
  let calls = 0;
  const stop = agentSignals.subscribe(() => calls++);
  agentSignals.note("db", { ref: CLAUDE, at: T0 });
  agentSignals.note("db", { ref: CLAUDE, at: T0 - 1 });
  agentSignals.note("db", null);
  expect(agentSignals.get("db")).toEqual({ ref: CLAUDE, at: T0 });
  expect(calls).toBe(1);
  stop();
  expect(newer(agentSignals.get("db"), { ref: CLAUDE, at: T0 + 1 })?.at).toBe(T0 + 1);
  expect(newer(null, null)).toBeNull();
});
