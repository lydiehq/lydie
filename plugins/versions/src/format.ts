import { parseActorRef } from "@lydie/plugin-api";
import type { DocumentVersion } from "@lydie/plugin-api";

import { whoIs } from "./contributors.ts";
import type { People } from "./contributors.ts";

// Who an actor ref is, in words, as the rest of the history names them.
export function authorName(ref: string, people: People, me: string | null): string {
  return whoIs(parseActorRef(ref), people, me).name;
}

export function versionTitle(version: DocumentVersion, people: People, me: string | null): string {
  const authors = [...new Set(version.authors.map((ref) => authorName(ref, people, me)))];
  const by = authors.length > 0 ? authors.join(", ") : null;
  switch (version.kind) {
    case "restore":
      return by ? `Restored by ${by}` : "Restored";
    case "before_write":
      return "Earlier version";
    case "external":
      return version.label ?? "Changed outside Lydie";
    default:
      return by ? `Edited by ${by}` : "Edited";
  }
}

export function versionTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const sameDay = date.toDateString() === now.toDateString();
  return new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { day: "numeric", month: "short" }),
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}
