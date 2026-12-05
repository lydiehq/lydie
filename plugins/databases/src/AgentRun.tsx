// An agent at work in the collection: a line above the views that says who is building it, and
// once it stops, lets the person it worked for undo the whole run from where it happened.
import { appName, useApp, useTabState, useWorkspace } from "@lydie/plugin-api";
import type { AppApi, HistorySession } from "@lydie/plugin-api";
import type { ViewRow } from "@lydie/plugin-api/databases";
import { useAccount } from "@lydie/plugin-api/hosted";
import { BotAvatar, Button, CloseRegular, formatTimelineTime } from "@lydie/plugin-api/ui";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import {
  agentOf,
  agentSignals,
  definitionStamps,
  isFreshAgentRow,
  newer,
  newestAgentStamp,
  phaseOf,
  plural,
  rowStamps,
  runFor,
  SHOWN_MS,
  WORKING_MS,
} from "./agent-run.ts";
import type { AgentSignal, UndoableRun } from "./agent-run.ts";
import { useViewContext } from "./context.tsx";

// The user id a folder or browser workspace runs as.
const LOCAL_USER_ID = "local";
// The run is looked up once the agent's changes pause for this long, not on every page it adds.
const LOOKUP_DELAY_MS = 1500;

// A view reports the pages it has loaded, so the bar knows of an agent's newest change in them.
export function useAgentRows(rows: readonly ViewRow[]) {
  const { databaseId } = useViewContext();
  useEffect(() => {
    agentSignals.note(databaseId, newestAgentStamp(rowStamps(rows)));
  }, [databaseId, rows]);
}

// Whether this page was made by an agent a moment ago, decided once when it first shows:
// scrolling a page back into view later does not replay its arrival.
export function useFreshRow(row: ViewRow | undefined): boolean {
  const [fresh] = useState(() => (row ? isFreshAgentRow(row, Date.now()) : false));
  return fresh;
}

// Tailwind for a page that just arrived (`--animate-row-in`, @lydie/ui).
export const FRESH_ROW = "animate-row-in motion-reduce:animate-none";

// Pages an agent adds together land one after another, top to bottom, not all at once: each
// fresh page that shows within a moment of the one before waits a step longer.
const STEP_MS = 70;
const MAX_WAIT_MS = 2400;
let wave = { at: 0, count: 0 };

export function freshDelay(now: number): number {
  if (now - wave.at > 400) wave = { at: now, count: 0 };
  wave.at = now;
  return Math.min(wave.count++ * STEP_MS, MAX_WAIT_MS);
}

// The style of a fresh page's arrival (its turn in the wave), decided once when it first shows.
export function useFreshStyle(fresh: boolean): { animationDelay: string } | undefined {
  const [delay] = useState(() => (fresh ? freshDelay(Date.now()) : 0));
  return fresh && delay > 0 ? { animationDelay: `${delay}ms` } : undefined;
}

function useMe(): string | null {
  const app = useApp();
  const { state } = useAccount();
  if (app.workspace.mode !== "synced") return LOCAL_USER_ID;
  return state.status === "signed-out" ? null : state.user.id;
}

// Sessions are read where the workspace keeps its journal: a synced window asks the hosted API
// (its replica only has what this device wrote), as the activity log does.
function sessionSource(app: AppApi) {
  const account = app.services?.account;
  const remote = app.workspace.mode === "synced" ? account?.callContract?.bind(account) : undefined;
  return {
    sessions: async (workspaceId: string): Promise<HistorySession[]> => {
      const input = { workspaceId, limit: 50 };
      const result = remote
        ? await remote("history.listSessions", input)
        : await app.backend.execute("history.listSessions", input);
      return result.sessions;
    },
    undo: (sessionId: string) =>
      remote
        ? remote("history.undoSession", { sessionId })
        : app.backend.execute("history.undoSession", { sessionId }, { scope: app.historyScope() }),
  };
}

// Draws again when the phase would change: working → done → gone. A change newer than `now`
// reads as working, so a new signal needs no tick of its own.
function useNow(signal: AgentSignal | null): number {
  const [now, setNow] = useState(() => Date.now());
  const at = signal?.at ?? null;
  useEffect(() => {
    if (at === null) return;
    const timers = [WORKING_MS, SHOWN_MS]
      .map((ms) => at + ms - Date.now())
      .filter((wait) => wait > 0)
      .map((wait) => setTimeout(() => setNow(Date.now()), wait + 50));
    return () => timers.forEach(clearTimeout);
  }, [at]);
  return now;
}

function useRun(signal: AgentSignal | null, me: string | null, shown: boolean): UndoableRun | null {
  const app = useApp();
  const { workspaceId } = useWorkspace();
  const mine = !!signal && agentOf(signal)?.onBehalfOf === me;
  const ref = signal?.ref ?? null;
  const at = signal?.at ?? null;
  const [found, setFound] = useState<{ ref: string; at: number; run: UndoableRun | null } | null>(
    null,
  );
  useEffect(() => {
    if (!shown || !mine || ref === null || at === null) return;
    let live = true;
    const timer = setTimeout(() => {
      void sessionSource(app)
        .sessions(workspaceId)
        .then((sessions) => live && setFound({ ref, at, run: runFor(sessions, { ref, at }, me) }))
        // No journal here (an older core): the bar goes without Undo.
        .catch(() => live && setFound({ ref, at, run: null }));
    }, LOOKUP_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [app, workspaceId, shown, mine, ref, at, me]);
  // The run found for an earlier change of the same agent still stands while the next loads.
  return mine && found?.ref === ref ? found.run : null;
}

export function AgentRunBar({ stateKey }: { stateKey: string }) {
  const app = useApp();
  const { definition, databaseId } = useViewContext();
  const me = useMe();
  const inRows = useSyncExternalStore(
    agentSignals.subscribe,
    () => agentSignals.get(databaseId),
    () => agentSignals.get(databaseId),
  );
  const inDefinition = useMemo(() => newestAgentStamp(definitionStamps(definition)), [definition]);
  const signal = newer(inRows, inDefinition);
  const [dismissedAt, setDismissedAt] = useTabState<number>(`${stateKey}:agent-dismissed`, 0);
  const now = useNow(signal);
  const phase = phaseOf(signal, dismissedAt, now);
  const run = useRun(signal, me, phase !== null);
  const [undoing, setUndoing] = useState(false);
  const agent = signal ? agentOf(signal) : null;
  if (!signal || !agent || !phase) return null;

  const name = appName(agent.app);
  const undo = async () => {
    if (!run) return;
    const confirmed = await app.confirm({
      message: `Undo ${plural(run.left, "change")} by ${name}?`,
      detail:
        "Everything left in this run is reverted, also what it changed outside this collection. Changes that someone edited since are kept.",
      confirmLabel: "Undo changes",
      destructive: true,
    });
    if (!confirmed) return;
    setUndoing(true);
    // A promise chain rather than try/finally, which the React Compiler cannot compile.
    await sessionSource(app)
      .undo(run.sessionId)
      .then((result) => {
        const undone = result.undoneIds.length;
        const skipped = result.skipped.length;
        app.notify({
          title: undone > 0 ? `Undid ${plural(undone, "change")}` : "Nothing was undone",
          ...(skipped > 0
            ? { description: `Skipped ${plural(skipped, "change")}. Activity has the details.` }
            : {}),
          kind: undone > 0 && skipped === 0 ? "success" : "warning",
        });
        setDismissedAt(Date.now());
      })
      .catch((error: unknown) =>
        app.notify({
          title: "Could not undo the run",
          ...(error instanceof Error ? { description: error.message } : {}),
          kind: "error",
        }),
      )
      .finally(() => setUndoing(false));
  };

  const working = phase === "working";
  return (
    <div
      role="status"
      data-testid="agent-run"
      data-phase={phase}
      className="mt-2 flex items-center gap-2 rounded-lg bg-gray-950/[0.03] py-1 pr-1 pl-2 text-sm text-gray-600"
    >
      <span className="relative flex shrink-0">
        <BotAvatar seed={`agent:${agent.app.toLowerCase()}`} size={18} />
        {working && <Pen size={18} />}
      </span>
      <span className="min-w-0 grow truncate">
        <span className="font-medium text-gray-900">{name}</span>{" "}
        {working ? (
          "is working here"
        ) : (
          <>
            {run ? `made ${plural(run.left, "change")}` : "worked here"}
            <span className="text-gray-400">
              {" · "}
              {formatTimelineTime(new Date(signal.at).toISOString(), "relative", new Date(now))}
            </span>
          </>
        )}
      </span>
      {run && (
        <Button size="xs" variant="ghost" isDisabled={undoing} onPress={() => void undo()}>
          Undo all
        </Button>
      )}
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Dismiss"
        onPress={() => setDismissedAt(signal.at)}
      >
        <CloseRegular aria-hidden />
      </Button>
    </div>
  );
}

// The agent is writing right now: a pen circling its face, as on the page's who-worked-on-this.
function Pen({ size }: { size: number }) {
  const outer = size + 6;
  return (
    <svg
      viewBox="0 0 100 100"
      aria-hidden
      width={outer}
      height={outer}
      className="pointer-events-none absolute -top-[3px] -left-[3px] animate-[spin_2.4s_linear_infinite] text-green-600 motion-reduce:animate-none"
    >
      <circle
        cx={50}
        cy={50}
        r={47}
        fill="none"
        stroke="currentColor"
        strokeWidth={5}
        strokeLinecap="round"
        strokeDasharray="30 18"
      />
    </svg>
  );
}
