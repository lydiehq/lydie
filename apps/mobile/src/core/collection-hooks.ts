import type { DatabaseDefinition, DatabaseView } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { LiveState } from "@lydie/store";
import { useEffect, useState, useSyncExternalStore } from "react";

import { openView, rememberedView, rememberView } from "./collection";
import { useAccount, useCore, useLive } from "./react";

// One row while the page is a collection, none otherwise.
export function useDefinition(id: string): LiveState<DatabaseDefinition> {
  const entry = useCore().live.definition(id);
  return useSyncExternalStore(entry.subscribe, entry.getSnapshot);
}

export type OpenView = {
  view: DatabaseView | null;
  // The view last open here is being read.
  isLoading: boolean;
  choose: (viewId: string) => void;
};

export function useOpenView(definition: DatabaseDefinition): OpenView {
  const { store } = useCore();
  const { id } = definition.database;
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    rememberedView(store, id)
      .catch(() => null)
      .then((saved) => {
        if (!stale) setChosen((now) => (now === undefined ? saved : now));
      });
    return () => {
      stale = true;
    };
  }, [store, id]);
  return {
    view: chosen === undefined ? null : openView(definition, chosen),
    isLoading: chosen === undefined,
    choose(viewId) {
      setChosen(viewId);
      rememberView(store, id, viewId).catch((error: unknown) =>
        console.warn("The open view was not kept", error),
      );
    },
  };
}

// Who "me" means in a view's filters.
export function useMe(): string {
  const { hosted } = useCore();
  const account = useAccount();
  return hosted && account.status !== "signed-out" ? account.user.id : "local";
}

// The people of a hosted workspace by user id; none on the notes on this phone.
export function useNames(): ReadonlyMap<string, string> {
  const { data } = useLive(queries.workspaceMembers(useCore().workspaceId));
  return new Map(data.map((member) => [member.userId, member.userName ?? member.userEmail ?? ""]));
}
