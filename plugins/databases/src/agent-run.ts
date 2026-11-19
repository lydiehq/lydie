// An agent at work in a collection, read from what the collection already carries: every page,
// property and view says who changed it last and when. No feed says "an agent is here", so the
// newest of those stamps is the signal, and the agent's session (for Undo) is looked up from it.
import { actorRef, parseActorRef } from "@lydie/plugin-api";
import type { Actor, HistorySession } from "@lydie/plugin-api";
import type { DatabaseDefinition, ViewRow } from "@lydie/plugin-api/databases";

// An agent whose last change is this recent counts as still working.
export const WORKING_MS = 20_000;
// After that the bar stays this long, so the run can still be undone from where it happened.
export const SHOWN_MS = 30 * 60_000;
// A page an agent made this recently arrives with a flourish. Longer than the animation: the
// page is stamped where it was written, and reaches this window a moment later.
export const FRESH_MS = 15_000;

export type AgentSignal = {
  // The agent's `ActorRef`, as the rows carry it.
  ref: string;
  // Its newest change here, ms since the epoch.
  at: number;
};

type Stamp = { by: string | null | undefined; at: string };

const isAgent = (ref: string | null | undefined): ref is string => !!ref?.startsWith("agent:");

export function newestAgentStamp(stamps: Iterable<Stamp>): AgentSignal | null {
  let newest: AgentSignal | null = null;
  for (const { by, at } of stamps) {
    if (!isAgent(by)) continue;
    const time = Date.parse(at);
    if (Number.isNaN(time)) continue;
    if (!newest || time > newest.at) newest = { ref: by, at: time };
  }
  return newest;
}

export function* rowStamps(rows: readonly ViewRow[]): Generator<Stamp> {
  for (const row of rows) {
    yield { by: row.updatedBy, at: row.updatedAt };
    yield { by: row.createdBy, at: row.createdAt };
  }
}

export function* definitionStamps(definition: DatabaseDefinition): Generator<Stamp> {
  const { database, properties, views } = definition;
  for (const item of [database, ...properties, ...views]) {
    yield { by: item.updatedBy, at: item.updatedAt };
    yield { by: item.createdBy, at: item.createdAt };
  }
}

export const newer = (a: AgentSignal | null, b: AgentSignal | null): AgentSignal | null =>
  !a || (b && b.at > a.at) ? b : a;

export type AgentPhase = "working" | "done" | null;

export function phaseOf(signal: AgentSignal | null, dismissedAt: number, now: number): AgentPhase {
  if (!signal || signal.at <= dismissedAt) return null;
  const age = now - signal.at;
  if (age < WORKING_MS) return "working";
  return age < SHOWN_MS ? "done" : null;
}

export const agentOf = (signal: AgentSignal): Extract<Actor, { type: "agent" }> | null => {
  const actor = parseActorRef(signal.ref);
  return actor.type === "agent" ? actor : null;
};

export type UndoableRun = { sessionId: string; left: number };

// The run of `signal`'s agent that `me` may undo: its newest session with something left in it.
// Sessions are the caller's own, newest first or not.
export function runFor(
  sessions: readonly HistorySession[],
  signal: AgentSignal,
  me: string | null,
): UndoableRun | null {
  let best: HistorySession | null = null;
  for (const session of sessions) {
    const { actor } = session;
    if (actor.type !== "agent" || actor.onBehalfOf !== me) continue;
    if (actorRef(actor) !== signal.ref) continue;
    if (session.count - session.undoneCount <= 0) continue;
    if (!best || session.lastAt > best.lastAt) best = session;
  }
  return best ? { sessionId: best.sessionId, left: best.count - best.undoneCount } : null;
}

export function isFreshAgentRow(row: ViewRow, now: number): boolean {
  if (!isAgent(row.createdBy)) return false;
  const age = now - Date.parse(row.createdAt);
  // A clock a little behind the writer's reads the page as made in the future.
  return age < FRESH_MS && age > -60_000;
}

// The newest agent stamp among the pages the views have loaded, per collection. Views report
// theirs; the bar reads the newest.
const signals = new Map<string, AgentSignal>();
const listeners = new Set<() => void>();

export const agentSignals = {
  get: (databaseId: string): AgentSignal | null => signals.get(databaseId) ?? null,
  note(databaseId: string, signal: AgentSignal | null) {
    if (!signal) return;
    const known = signals.get(databaseId);
    if (known && known.at >= signal.at) return;
    signals.set(databaseId, signal);
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  clear() {
    signals.clear();
  },
};

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
