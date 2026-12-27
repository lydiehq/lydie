import type { HandoffPlanHandle } from "@lydie/plugin-api/hosted";

// A run that finished or failed may run again (it resumes); one still running is joined, so the
// hand-off never runs twice at once.
export type PlanRun<R> =
  | { kind: "planned" }
  | { kind: "running"; result: Promise<R> }
  | { kind: "done" }
  | { kind: "failed"; error: unknown };

export function handoffPlans<P, R>() {
  const plans = new WeakMap<HandoffPlanHandle, { plan: P; run: PlanRun<R> }>();
  return {
    add(handle: HandoffPlanHandle, plan: P): void {
      plans.set(handle, { plan, run: { kind: "planned" } });
    },
    status(handle: HandoffPlanHandle): PlanRun<R> | null {
      return plans.get(handle)?.run ?? null;
    },
    run(handle: HandoffPlanHandle, start: (plan: P) => Promise<R>): Promise<R> {
      const entry = plans.get(handle);
      if (!entry) return Promise.reject(new Error("Unknown hand-off plan"));
      if (entry.run.kind === "running") return entry.run.result;
      const result = Promise.resolve(entry.plan).then(start);
      const run: PlanRun<R> = { kind: "running", result };
      entry.run = run;
      result.then(
        () => {
          if (entry.run === run) entry.run = { kind: "done" };
        },
        (error: unknown) => {
          if (entry.run === run) entry.run = { kind: "failed", error };
        },
      );
      return result;
    },
  };
}
