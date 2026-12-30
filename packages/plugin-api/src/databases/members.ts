import { parseActorRef } from "@lydie/contract";
import type { DatabaseProperty, GroupKey, PropertyType, WorkspaceMemberRow } from "@lydie/contract";
import { groupLabel } from "@lydie/contract/collection";
import { useMemo } from "react";

import { useQuery, useWorkspace } from "../react.tsx";
import { LOCAL_USER_ID, whoIs } from "../who.ts";

// Workspace members by user id (empty in local mode, where the only person is "local").
export function useMembers(): Map<string, WorkspaceMemberRow> {
  const workspace = useWorkspace();
  const { data } = useQuery("workspace.members", { workspaceId: workspace.workspaceId });
  return useMemo(() => new Map(data.map((m) => [m.userId, m])), [data]);
}

// What people go by, by user id. In a folder the only person there is goes by "local".
export function usePeopleNames(): ReadonlyMap<string, string> {
  const members = useMembers();
  return useMemo(
    () =>
      new Map([
        ["local", "Me"],
        ...[...members.values()].map(
          (m) => [m.userId, m.userName ?? m.userEmail ?? m.userId] as const,
        ),
      ]),
    [members],
  );
}

type Members = ReadonlyMap<string, Pick<WorkspaceMemberRow, "userName" | "userEmail">>;

// Who a value of a person, created by or updated by property is, in its cells and its groups. A person
// property also holds names as they were typed.
export function personLabel(type: PropertyType, ref: string, members: Members): string {
  if (ref === LOCAL_USER_ID) return "Me";
  const member = members.get(ref);
  if (member) return member.userName || member.userEmail || ref;
  return type === "person" ? ref : whoIs(parseActorRef(ref), new Map(), null).name;
}

// `groupLabel` for a view's group; `label` is the group's own (ViewGroup.label), which it has for
// the people the workspace knows.
export function useGroupLabel(): (
  key: GroupKey,
  property: DatabaseProperty | undefined,
  label: string | undefined,
  spansYears: boolean,
) => string {
  const members = useMembers();
  return (key, property, label, spansYears) =>
    groupLabel(
      key,
      property,
      label ??
        (key !== null && property && PEOPLE.has(property.type)
          ? personLabel(property.type, key, members)
          : undefined),
      spansYears,
    );
}

const PEOPLE = new Set<PropertyType>(["person", "createdBy", "updatedBy"]);
