// What the panel is doing for one publication: sending an action, or following the run it queued.
export type RunState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "watching"; runId: string }
  | { kind: "failed"; message: string };

export type RunEvent =
  | { type: "submit" }
  | { type: "submitted"; runId: string | null }
  | { type: "failed"; message: string }
  | { type: "finished"; runId: string };

export const IDLE: RunState = { kind: "idle" };

export function transition(state: RunState, event: RunEvent): RunState {
  switch (event.type) {
    case "submit":
      return state.kind === "submitting" ? state : { kind: "submitting" };
    case "submitted":
      if (state.kind !== "submitting") return state;
      return event.runId ? { kind: "watching", runId: event.runId } : IDLE;
    case "failed":
      return state.kind === "submitting" ? { kind: "failed", message: event.message } : state;
    case "finished":
      return state.kind === "watching" && state.runId === event.runId ? IDLE : state;
  }
}

export function applyRunEvent(
  runs: ReadonlyMap<string, RunState>,
  publicationId: string,
  event: RunEvent,
): ReadonlyMap<string, RunState> {
  const current = runs.get(publicationId) ?? IDLE;
  const next = transition(current, event);
  if (next === current) return runs;
  const copy = new Map(runs);
  if (next.kind === "idle") copy.delete(publicationId);
  else copy.set(publicationId, next);
  return copy;
}

// The runs to follow, for publications still listed.
export function watchedRuns(
  runs: ReadonlyMap<string, RunState>,
  listed: readonly string[],
): [publicationId: string, runId: string][] {
  const out: [string, string][] = [];
  for (const id of listed) {
    const state = runs.get(id);
    if (state?.kind === "watching") out.push([id, state.runId]);
  }
  return out;
}
