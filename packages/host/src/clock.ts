import type { Clock } from "@lydie/contract/screens";

export const clock: Clock = {
  now: Date.now,
  dayText(timestamp) {
    const day = new Date(timestamp);
    const isThisYear = day.getFullYear() === new Date().getFullYear();
    return day.toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      ...(isThisYear ? {} : { year: "numeric" }),
    });
  },
};
