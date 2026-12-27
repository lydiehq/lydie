import { personName, whoIs } from "@lydie/plugin-api";
import type { Actor, People, WhoAvatar } from "@lydie/plugin-api";

export type ActorInfo = {
  kind: Actor["type"];
  // Stable key for the filter: one per person, per agent app, per system actor.
  key: string;
  name: string;
  // The person an agent worked for, when it is worth saying (several people in the workspace).
  onBehalfOf: string | null;
  avatar: WhoAvatar;
};

// `members`: the workspace's people by user id (empty in local mode). `local`: this window is a
// folder or browser workspace, where the one person is "You".
export function describeActor(actor: Actor, members: People, local: boolean): ActorInfo {
  const alone = local && members.size === 0;
  const name = (id: string) => (alone ? "You" : personName(id, members, null));
  const { name: named, avatar } = whoIs(actor, members, null);
  switch (actor.type) {
    case "user":
      return {
        kind: "user",
        key: `user:${actor.id}`,
        name: name(actor.id),
        onBehalfOf: null,
        avatar,
      };
    case "agent":
      return {
        kind: "agent",
        key: `agent:${actor.app.toLowerCase()}`,
        name: named,
        // Only where more than one person could have asked.
        onBehalfOf: members.size > 1 ? name(actor.onBehalfOf) : null,
        avatar,
      };
    case "system":
      return {
        kind: "system",
        key: `system:${actor.id}`,
        name: named,
        onBehalfOf: null,
        avatar,
      };
  }
}
