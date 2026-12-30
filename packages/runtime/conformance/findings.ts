import type { SeedIds } from "./seeds.ts";
import type { Script } from "./stories.ts";

// `signature`: how the fuzzer names it (fuzz/compare.ts), so that it reports only what is new.
export type Finding = Script & { about: string; signature?: RegExp };

// What the fuzzer found that is not as it should be, each as small as it gets, until it is fixed. The
// recordings (recordings/found/) hold what the core does today.
export function findings(_ids: SeedIds): Finding[] {
  return [];
}
