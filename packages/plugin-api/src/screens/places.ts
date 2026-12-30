import { sectionName } from "@lydie/contract/screens";
import type { SearchPorts } from "@lydie/contract/screens";

import type { Backend } from "../backend.ts";
import type { Opened } from "../recents.ts";

const never = () => () => {};

// Which section a page stands in, for screens that say where a page is, without the tree of the sidebar.
// `me`: who is signed in; null on a workspace without accounts, which has no sections.
export function pagePlaces(
  backend: Backend,
  me: string | null,
  opened: () => readonly Opened[],
): SearchPorts["tree"] {
  if (me === null) {
    const read = { isLoading: false, items: [] };
    return {
      getSnapshot: () => read,
      subscribe: never,
      opened,
      sectionOf: () => null,
      place() {},
    };
  }
  const { workspaceId } = backend.info;
  const teamspaces = backend.live("workspace.teamspaces", { workspaceId });
  const memberships = backend.live("teamspace.memberships", { workspaceId, userId: me });
  return {
    getSnapshot: () => ({
      isLoading: teamspaces.getSnapshot().isLoading || memberships.getSnapshot().isLoading,
      items: [],
    }),
    subscribe(listener) {
      const offs = [teamspaces.subscribe(listener), memberships.subscribe(listener)];
      return () => {
        for (const off of offs) off();
      };
    },
    opened,
    sectionOf: (page) =>
      sectionName(page, me, teamspaces.getSnapshot().data, memberships.getSnapshot().data),
    place() {},
  };
}
