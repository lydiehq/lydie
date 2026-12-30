import { load } from "./host.ts";
import type { Host } from "./host.ts";
import { createPlayer } from "./play.ts";
import type { Core } from "./play.ts";
import { firstDifference } from "./recording.ts";
import type { Recording, Seed } from "./recording.ts";

export type Mismatch = { step: number; what: string };

// Plays a recording on an empty host. Null when every step did what it says.
export async function replay(
  recording: Recording,
  seed: Seed | null,
  host: Host,
  core?: Core,
): Promise<Mismatch | null> {
  if (seed) await load(host, seed.state);
  const player = await createPlayer(host, core);
  for (const [step, { expect, ...action }] of recording.steps.entries()) {
    const difference = firstDifference(expect, await player.step(action));
    if (difference) return { step, what: difference };
  }
  return null;
}
