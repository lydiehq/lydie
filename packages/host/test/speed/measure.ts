// Time as the work's own: how a machine tells it is a `Clock` (machine.ts for Bun; on the phone, the app's).
import type { Statement } from "../../../store/test/native.ts";

export type Clock = {
  // Starts counting; what it returns says the milliseconds since.
  start(): () => number;
  // Lets everything else that is waiting have its turn.
  turn(): Promise<void>;
  // How much longer than on the reference work takes right now.
  pace(): number;
  // Before each measure.
  tidy(): void;
  // Between two letters of someone who types fast, in this machine's time.
  letterMs: number;
};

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
  // `run` resolves when what was asked for is there; what it set off is waited for after that. It may say
  // itself how long the part that counts took.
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

export function createMeter(clock: Clock): Meter {
  let heard = 0;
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
        const spent = clock.start();
        await clock.turn();
        turn++;
        if (heard !== known) {
          last = turn;
          since = performance.now();
        }
        if (turn - last <= TURNS_AFTER) worked += spent();
      }
      return worked;
    },
    async work(run) {
      await meter.quiet();
      clock.tidy();
      meter.statements = [];
      const before = clock.pace();
      const spent = clock.start();
      const said = await run();
      const ms = typeof said === "number" ? said : spent();
      const settledMs = ms + (await meter.quiet());
      const by = (before + clock.pace()) / 2;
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

// The turns of the loop go on meanwhile, and the core stays at its speed.
export async function pause(clock: Clock, ms: number): Promise<void> {
  const until = performance.now() + ms;
  while (performance.now() < until) await clock.turn();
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
