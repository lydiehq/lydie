import { appName, FILE_BRIDGE_ID, LOCAL_USER_ID, parseActorRef, whoIs } from "@lydie/plugin-api";
import type { People, WhoAvatar } from "@lydie/plugin-api";

// Who wrote something: a name, and the avatar to draw, as the activity log draws them.
export type Author = { name: string; avatar: WhoAvatar };

export function authorOf(ref: string | null, people: People): Author {
  if (!ref) return { name: "Someone", avatar: { kind: "person", seed: "someone", image: null } };
  const actor = parseActorRef(ref);
  const { avatar } = whoIs(actor, people, null);
  if (actor.type === "system") {
    return { name: actor.id === FILE_BRIDGE_ID ? "Another program" : "Lydie", avatar };
  }
  if (actor.type === "agent") {
    const app = actor.app ? appName(actor.app) : "An agent";
    const person = people.get(actor.onBehalfOf);
    return { name: person?.name ? `${app}, for ${person.name}` : app, avatar };
  }
  const name = people.get(actor.id)?.name ?? (actor.id === LOCAL_USER_ID ? "You" : "Someone");
  return { name, avatar };
}
