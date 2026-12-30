import type { ClipRule } from "../capture.ts";
import type { DatabaseProperty } from "./entities.ts";
import { isStoredType } from "./entities.ts";

// The property a field of a clip goes to in a collection that takes it (`ClipRule`): null when the
// rule leaves the field out, undefined when no property takes it (it stays on the page under its
// own name). Shared by the runtime, which files the clip, and the settings, which show it.
export function clipProperty(
  key: string,
  rule: ClipRule,
  properties: readonly DatabaseProperty[],
): DatabaseProperty | null | undefined {
  const chosen = rule.fields?.[key];
  if (chosen === null) return null;
  const stored = properties.filter(
    (p) => isStoredType(p.type) && p.type !== "uniqueId" && !p.deletedAt,
  );
  // A chosen property that was deleted since: by name again.
  const picked = chosen ? stored.find((p) => p.id === chosen) : undefined;
  if (picked) return picked;
  const name = key.toLowerCase();
  return (
    stored.find((p) => p.key === key) ??
    stored.find((p) => p.key.toLowerCase() === name || p.name.toLowerCase() === name)
  );
}
