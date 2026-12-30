// How the globals a host supplies (../../host/globals.d.ts) must behave, as far as the core relies on it.
// Runs in any JavaScript: a browser, Bun, or the context of a native app.
import { addresses } from "./addresses.ts";
import type { HostCase, Scope } from "./case.ts";
import { data } from "./data.ts";
import { events } from "./events.ts";
import { network } from "./network.ts";
import { time } from "./time.ts";

export type { HostCase, Scope } from "./case.ts";
export const hostCases: readonly HostCase[] = [
  ...time,
  ...data,
  ...addresses,
  ...events,
  ...network,
];

// `detail`: null when it is as it must be.
export type HostResult = { global: string; name: string; detail: string | null };

const LIMIT_MS = 15_000;

export async function runHostCase(
  { global, name, run }: HostCase,
  scope: Scope,
  server = "",
): Promise<HostResult> {
  let timer: ReturnType<Scope["setTimeout"]> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = scope.setTimeout?.(() => resolve(`no answer in ${LIMIT_MS / 1000} s`), LIMIT_MS);
  });
  try {
    const answer = Promise.resolve(run(scope, server));
    return { global, name, detail: await Promise.race([answer, late]) };
  } catch (error) {
    return { global, name, detail: `it threw ${String(error)}` };
  } finally {
    scope.clearTimeout?.(timer);
  }
}

// `server`: the address `server.ts` printed. Without it the network's cases are left out.
export async function runHostSuite(scope: Scope, server?: string): Promise<HostResult[]> {
  const results: HostResult[] = [];
  for (const each of hostCases)
    if (server || !each.needsServer) results.push(await runHostCase(each, scope, server));
  return results;
}
