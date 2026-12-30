// Time as this thread's processor time, so that what else the machine does hardly counts. The phone runs the
// core on one thread, and here SQLite is on it too: a sum of the work, not of the waiting.
import { numberOfDFGCompiles } from "bun:jsc";

import { threadTime } from "../../../store/test/thread-time.ts";
import { PHONE } from "./budgets.ts";
import type { Clock } from "./measure.ts";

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

// What `spin` takes on the machine the budgets were set on: a fast core of an Apple M3. Work is told in that
// machine's time, by what `spin` takes right before it: a shared runner is slower, and so is a laptop whose
// slow cores have the work.
const SPINS = 100_000;
const REFERENCE_MS = 1.39;
const REFERENCE_COMPILED_MS = 0.35;

function pace(reference: number): number {
  const times = Array.from({ length: 3 }, () => {
    const start = threadTime();
    spin(SPINS);
    return threadTime() - start;
  });
  const fastest = Math.min(...times);
  // Everything is divided by it.
  if (!(fastest > 0)) throw new Error("This machine's clock is too coarse to measure with");
  return fastest / reference;
}

const LETTER_MS = 150;

export function bunClock(): Clock {
  const reference = isInterpreted() ? REFERENCE_MS : REFERENCE_COMPILED_MS;
  return {
    start() {
      const since = threadTime();
      return () => threadTime() - since;
    },
    turn: () => new Promise((resolve) => setImmediate(resolve)),
    pace: () => pace(reference),
    tidy: () => Bun.gc(true),
    letterMs: LETTER_MS / PHONE,
  };
}
