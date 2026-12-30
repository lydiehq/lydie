// The pages opened on a device, newest first, and what "Jump back in" makes of them.
export type Opened = { id: string; at: number };

export const RECENT_LIMIT = 50;

export function recordOpen(
  list: readonly Opened[],
  id: string,
  now: number,
  max = RECENT_LIMIT,
): Opened[] {
  return [{ id, at: now }, ...list.filter((o) => o.id !== id)].slice(0, max);
}

// What was opened here, then what changed lately and was not (another device, a teammate, a fresh
// install).
export function jumpList(
  opened: readonly Pick<Opened, "id">[],
  changed: readonly { id: string }[],
  limit: number,
): string[] {
  const ids = opened.slice(0, limit).map((o) => o.id);
  for (const doc of changed) {
    if (ids.length >= limit) break;
    if (!ids.includes(doc.id)) ids.push(doc.id);
  }
  return ids;
}
