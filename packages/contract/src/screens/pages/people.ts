import { parseActorRef } from "../../entities.ts";
import type { ActorRef } from "../../entities.ts";

const titled = (app: string) =>
  app
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");

// Who wrote something, in words.
export function authorName(
  ref: ActorRef | null,
  names: ReadonlyMap<string, string>,
  userId: string | null,
): string {
  if (!ref) return "Someone";
  const actor = parseActorRef(ref);
  if (actor.type === "system") return "Lydie";
  if (actor.type === "user")
    return actor.id === userId ? "You" : (names.get(actor.id) ?? "Someone");
  const app = titled(actor.app ?? "") || "An agent";
  if (actor.onBehalfOf === userId) return `${app}, for you`;
  const person = names.get(actor.onBehalfOf);
  return person ? `${app}, for ${person}` : app;
}
