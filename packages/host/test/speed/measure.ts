// Time as this thread's processor time, so that what else the machine does hardly counts. The phone runs the
// core on one thread, and here SQLite is on it too: a sum of the work, not of the waiting.
import { numberOfDFGCompiles } from "bun:jsc";

import type { Statement } from "../../../store/test/native.ts";

function spin(times: number): number {
  let sum = 0;
  for (let i = 0; i < times; i++) sum = (sum + i * 7) % 1_000_003;
  return sum;
}

// What JavaScriptCore answers for any function while its compilers are off.
const NEVER = 1_000_000;

export function isInterpreted(): boolean {
  for (let i = 0; i < 300; i++) spin(2_000);
  return numberOfDFGCompiles(spin) === NEVER;
}

export type Work = {
  // Until what was asked for is there.
  ms: number;
  // Until everything it set off is done.
  settledMs: number;
  sqlMs: number;
  // How long this machine took for the work, by the reference's time for it.
  pace: number;
  statements: number;
  // Statements that only read, and came after the first write had ended: live queries that ran again.
  reruns: number;
};

export type Meter = {
  heard: (statement: Statement) => void;
  // `run` resolves when what was asked for is there; what it set off is waited for after that.
  work(run: () => unknown): Promise<Work>;
  // Waits, and says how long the core worked meanwhile. Never asleep: a core that rests for a few
  // milliseconds is clocked down, and what is measured next takes up to three times as long.
  quiet(): Promise<number>;
  statements: Statement[];
};

// Longer than any timer between a write and the last query that follows from it.
const QUIET_MS = 25;
// Until the rows of a statement are State. Later turns with nothing to do are not the core's work, but cost
// something too: the engine looks after its heap in them.
const TURNS_AFTER = 5;

// What `spin` takes on the machine the budgets were set on: a fast core of an Apple M3. Work is told in that
// machine's time, by what `spin` takes right before it: a shared runner is slower, and so is a laptop whose
// slow cores have the work.
const SPINS = 100_000;
const REFERENCE_MS = 1.39;
const REFERENCE_COMPILED_MS = 0.35;

const spent = (since: ReturnType<typeof process.threadCpuUsage>) => {
  const { user, system } = process.threadCpuUsage(since);
  return (user + system) / 1000;
};

function pace(reference: number): number {
  const times = Array.from({ length: 3 }, () => {
    const start = process.threadCpuUsage();
    spin(SPINS);
    return spent(start);
  });
  return Math.min(...times) / reference;
}

export function createMeter(): Meter {
  let heard = 0;
  const reference = isInterpreted() ? REFERENCE_MS : REFERENCE_COMPILED_MS;
  const meter: Meter = {
    statements: [],
    heard(statement) {
      heard++;
      meter.statements.push(statement);
    },
    async quiet() {
      let worked = 0;
      let turn = 0;
      let last = 0;
      let since = performance.now();
      while (performance.now() - since < QUIET_MS) {
        const known = heard;
        const start = process.threadCpuUsage();
        await new Promise((resolve) => setImmediate(resolve));
        turn++;
        if (heard !== known) {
          last = turn;
          since = performance.now();
        }
        if (turn - last <= TURNS_AFTER) worked += spent(start);
      }
      return worked;
    },
    async work(run) {
      await meter.quiet();
      Bun.gc(true);
      meter.statements = [];
      const before = pace(reference);
      const start = process.threadCpuUsage();
      await run();
      const ms = spent(start);
      const settledMs = ms + (await meter.quiet());
      const by = (before + pace(reference)) / 2;
      const found = meter.statements;
      const written = found.findIndex(({ writes, sql }) => writes && sql === "COMMIT");
      return {
        ms: ms / by,
        settledMs: settledMs / by,
        sqlMs: found.reduce((sum, each) => sum + each.ms, 0) / by,
        pace: by,
        statements: found.length,
        reruns: written < 0 ? 0 : found.slice(written).filter(({ writes }) => !writes).length,
      };
    },
  };
  return meter;
}

export const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

export type Result = Work & { runs: number };

export function createResults() {
  const all = new Map<string, Work[]>();
  return {
    add(name: string, work: Work) {
      all.set(name, [...(all.get(name) ?? []), work]);
    },
    summary(): Record<string, Result> {
      return Object.fromEntries(
        [...all].map(([name, works]) => {
          const of = (key: keyof Work) => median(works.map((work) => work[key]));
          return [
            name,
            {
              ms: of("ms"),
              settledMs: of("settledMs"),
              sqlMs: of("sqlMs"),
              pace: of("pace"),
              statements: of("statements"),
              reruns: of("reruns"),
              runs: works.length,
            },
          ];
        }),
      );
    },
  };
}
export type Results = ReturnType<typeof createResults>;
