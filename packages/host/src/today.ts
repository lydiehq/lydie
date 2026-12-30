// How long the day lasts from `now` on the phone's clock.
export function msLeftToday(now: Date): number {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime();
}
