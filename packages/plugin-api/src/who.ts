import type { Actor } from "@lydie/contract";
import type { AgentMark } from "@lydie/ui";

import { appMark, appName } from "./actors.ts";

// Who did something, in words and as an avatar, the same in the activity log, comments and a
// page's history. People come from the workspace's members (hosted); agents are named by their
// app; the system by what it is.

// The user id a folder or browser workspace runs as.
export const LOCAL_USER_ID = "local";
// The system actor for changes made to a folder's files outside Lydie.
export const FILE_BRIDGE_ID = "file-bridge";

export type Person = {
  name: string | null;
  email: string | null;
  image: string | null;
  role?: "owner" | "admin" | "member" | "guest" | null;
};
// The workspace's people by user id (empty outside a hosted workspace).
export type People = ReadonlyMap<string, Person>;

export type WhoAvatar =
  | { kind: "person"; seed: string; image: string | null }
  | {
      kind: "agent";
      seed: string;
      mark: AgentMark | null;
      // The person it worked for, when more than one person could have asked.
      behalf: { seed: string; image: string | null } | null;
    }
  | { kind: "lydie" };

export type Who = {
  name: string;
  // The person an agent worked for, when more than one person could have asked.
  forName: string | null;
  avatar: WhoAvatar;
};

// `me`: this window's user, who reads as "You" (null: nobody but the local user does).
export function personName(id: string, people: People, me: string | null): string {
  if (id === me || id === LOCAL_USER_ID) return "You";
  const person = people.get(id);
  return person?.name || person?.email || "A former member";
}

export function systemName(id: string): string {
  return id === FILE_BRIDGE_ID ? "File sync" : "Lydie";
}

export function whoIs(actor: Actor, people: People, me: string | null): Who {
  switch (actor.type) {
    case "user":
      return {
        name: personName(actor.id, people, me),
        forName: null,
        avatar: { kind: "person", seed: actor.id, image: people.get(actor.id)?.image ?? null },
      };
    case "agent": {
      const several = people.size > 1;
      return {
        name: appName(actor.app),
        forName: several
          ? actor.onBehalfOf === me
            ? "you"
            : personName(actor.onBehalfOf, people, me)
          : null,
        avatar: {
          kind: "agent",
          seed: `agent:${actor.app.toLowerCase()}`,
          mark: appMark(actor.app),
          behalf: several
            ? { seed: actor.onBehalfOf, image: people.get(actor.onBehalfOf)?.image ?? null }
            : null,
        },
      };
    }
    case "system":
      return { name: systemName(actor.id), forName: null, avatar: { kind: "lydie" } };
  }
}
