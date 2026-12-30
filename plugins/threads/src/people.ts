import { parseActorRef, whoIs } from "@lydie/plugin-api";
import type { People, WhoAvatar } from "@lydie/plugin-api";

// The picture of who wrote something, drawn as in the activity log. Their name is in the State.
export const avatarOf = (ref: string | null, people: People): WhoAvatar =>
  ref
    ? whoIs(parseActorRef(ref), people, null).avatar
    : { kind: "person", seed: "someone", image: null };
