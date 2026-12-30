// The smallest plan that still goes wrong in the same way: first without whole devices, then without
// runs of steps, then with less waiting.
import type { Plan, Step } from "./plan.ts";

type Fails = (plan: Plan) => Promise<boolean>;

export async function shrink(plan: Plan, fails: Fails, budget = 400): Promise<Plan> {
  let best = plan;
  const take = async (next: Plan) => {
    if (budget-- <= 0 || !(await fails(next))) return false;
    best = next;
    return true;
  };

  for (let n = best.devices.length - 1; n >= 0 && best.devices.length > 1; n--) {
    await take({
      ...best,
      devices: best.devices.filter((_, at) => at !== n),
      steps: best.steps
        .filter(({ device }) => device !== n)
        .map((step) => (step.device > n ? { ...step, device: step.device - 1 } : step)),
    });
  }
  let isSmaller = true;
  while (isSmaller && budget > 0) {
    isSmaller = false;
    for (let size = Math.ceil(best.steps.length / 2); size >= 1; size = Math.floor(size / 2)) {
      for (let at = best.steps.length - size; at > -size; at -= size) {
        const from = Math.max(0, at);
        const without = best.steps.filter((_, n) => n < from || n >= from + size);
        // The time they took goes by all the same, or the rest would happen at another moment.
        const waited = best.steps
          .slice(from, from + size)
          .reduce((sum, { after }) => sum + after, 0);
        const next = without[from];
        const later = next ? without.with(from, { ...next, after: next.after + waited }) : without;
        if ((await take({ ...best, steps: without })) || (await take({ ...best, steps: later })))
          isSmaller = true;
      }
    }
  }
  const edit = async (at: number, change: Partial<Step>) =>
    take({ ...best, steps: best.steps.with(at, { ...best.steps[at]!, ...change }) });
  for (let at = 0; at < best.steps.length; at++) {
    const { after, act } = best.steps[at]!;
    for (const less of [0, 10, 100, 1000])
      if (less < after && (await edit(at, { after: less }))) break;
    if ("times" in act && act.times > 1) await edit(at, { act: { ...act, times: 1 } });
    if ("page" in act && act.page !== 0) await edit(at, { act: { ...act, page: 0 } });
    if ("under" in act && act.under !== null) await edit(at, { act: { ...act, under: null } });
  }
  for (let n = 0; n < best.devices.length; n++)
    if (best.devices[n]!.skew !== 0)
      await take({ ...best, devices: best.devices.with(n, { ...best.devices[n]!, skew: 0 }) });
  return best;
}
