// The world of a recording (scripts/screens/harness.ts: its store, seed, clock and gates) as the `Backend` of a
// page. The driver is the page's own, over the ports the web gives it.
import { createLocalBackend, serveBackend } from "@lydie/app/backend";
import type { LocalBackend } from "@lydie/app/backend";
import type { Recording } from "@lydie/contract/screens";
import type { LiveState } from "@lydie/plugin-api";
import type { Page } from "playwright";

import { openHarness } from "../../../../scripts/screens/harness.ts";
import type { World } from "../../../../scripts/screens/harness.ts";
import { WORKSPACE } from "../../../../scripts/screens/written.ts";

export type Bridge = {
  lydieRequest(service: string, method: string, input: unknown): Promise<unknown>;
  lydieSubscribe(id: number, service: string, stream: string, params: unknown): Promise<void>;
  lydieUnsubscribe(id: number): Promise<void>;
  lydieEvent(id: number, event: unknown): void;
  lydieOpen(path: string): void;
};

type Harness = Awaited<ReturnType<typeof openHarness>>;

// `reads`: what the screen asks for, which its gates hold or fail. The window around it is let through.
function gatedBackend({ gated, gate, ...world }: World, hosted: boolean, reads: readonly string[]) {
  const local = createLocalBackend({
    store: world.store,
    runtime: world.runtime,
    events: world.events,
    info: { mode: hosted ? "synced" : "local", workspaceId: WORKSPACE, persistent: true },
  });
  const opened = new Set<() => void>();
  const backend = {
    ...local,
    execute: (id: string, input: unknown, options: unknown) =>
      gated(reads.includes(id) ? "pages" : "writes", () =>
        local.execute(id as never, input as never, options as never),
      ),
    query: (name: string, params: unknown) =>
      reads.includes(name)
        ? gated("pages", () => local.query(name as never, params as never))
        : local.query(name as never, params as never),
    live(name: string, params: unknown) {
      const inner = local.live(name as never, params as never);
      if (!reads.includes(name)) return inner;
      let shown: LiveState<unknown> = { data: [], isLoading: true, error: undefined };
      const look = () => {
        const shut = gate("pages");
        if (!shut) shown = inner.getSnapshot();
        // As the store has it, a query that failed says so until something changes.
        else if (shut.error) shown = { data: [], isLoading: false, error: shut.error };
        return !shut || shut.error !== null;
      };
      return {
        key: inner.key,
        getSnapshot: () => shown,
        subscribe(listener: () => void) {
          const tell = () => void (look() && listener());
          const open = () => {
            if (!shown.error) tell();
          };
          const off = inner.subscribe(tell);
          look();
          opened.add(open);
          return () => {
            off();
            opened.delete(open);
          };
        },
      };
    },
  } as unknown as LocalBackend;
  return { backend, released: () => opened.forEach((open) => open()) };
}

export async function openWorld(
  page: Page,
  recording: Recording,
  reads: readonly string[],
): Promise<{ harness: Harness; released(): void; close(): Promise<void> }> {
  const { steps: _, start: __, version: ___, ...script } = recording;
  const harness = await openHarness(script);
  const { backend, released } = gatedBackend(harness.world, Boolean(script.context.hosted), reads);
  const { requests, streams } = serveBackend(backend) as unknown as {
    requests: Record<string, (input: unknown) => unknown>;
    streams: Record<string, (params: unknown, emit: (event: unknown) => void) => () => void>;
  };
  const offs = new Map<number, () => void>();
  let isOpen = true;
  const bridge: Pick<Bridge, "lydieRequest" | "lydieSubscribe" | "lydieUnsubscribe"> = {
    lydieRequest: async (_service, method, input) => requests[method]!(input),
    async lydieSubscribe(id, _service, stream, params) {
      const emit = (event: unknown) => {
        if (!isOpen) return;
        page
          .evaluate(([to, what]) => (window as unknown as Bridge).lydieEvent(to, what), [
            id,
            event,
          ] as const)
          .catch(() => {});
      };
      offs.set(id, streams[stream]!(params, emit));
    },
    async lydieUnsubscribe(id) {
      offs.get(id)?.();
      offs.delete(id);
    },
  };
  for (const [name, run] of Object.entries(bridge)) await page.exposeFunction(name, run);
  return {
    harness,
    released,
    async close() {
      isOpen = false;
      for (const off of offs.values()) off();
      await backend.settled();
      await backend.close();
      await harness.close();
    },
  };
}
