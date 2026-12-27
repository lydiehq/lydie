import { spaceName, teamspacesShown } from "@lydie/contract";
import { queries } from "@lydie/store";
import { Alert } from "react-native";

import { alertFailure } from "@/components/alert-failure";
import { useAsking } from "@/core/collection-hooks";
import { movePage, moveQuestion, moveToSection } from "@/core/page-actions";
import { useCore } from "@/core/react";
import { cloud } from "@/core/session-native";
import { toasts } from "@/core/toast";
import type { Placement } from "@/core/tree-drag";

export type MoveTo = Placement & {
  // For the top level of another section than the page's own: a teamspace, or null for the private one.
  teamspaceId?: string | null;
};

const failed = alertFailure("Could not move the page");

// Moves a page, and asks first when other people would see it. `onMoved` is called when it is done, not
// when it was called off or refused.
export function useMove() {
  const core = useCore();
  const { me } = useAsking();

  const nameOf = async (teamspaceId: string | null) => {
    if (teamspaceId === null) return "Private";
    const teamspaces = await core.store.query(queries.teamspaces(core.workspaceId));
    const found = teamspaces.find((each) => each.id === teamspaceId);
    return found ? spaceName(found, teamspacesShown(teamspaces)) : "the teamspace";
  };

  return (id: string, to: MoveTo, onMoved: () => void = () => {}) => {
    const { parentId, teamspaceId, beforeId, afterId } = to;
    const beside = { ...(beforeId ? { beforeId } : {}), ...(afterId ? { afterId } : {}) };
    const run = async () => {
      if (parentId === null && teamspaceId !== undefined && cloud) {
        await moveToSection(core, cloud.session.api, id, teamspaceId, beside);
        toasts.show({ message: `Moved to ${await nameOf(teamspaceId)}`, kind: "success" });
      } else await movePage(core, id, parentId, beside);
      onMoved();
    };
    const target =
      parentId !== null ? { parentId } : teamspaceId !== undefined ? { teamspaceId } : null;
    const asked = target ? moveQuestion(core, me, id, target) : Promise.resolve(null);
    asked
      .then((question) => {
        if (!question) return run();
        Alert.alert(question.message, question.detail, [
          { text: "Cancel", style: "cancel" },
          { text: "Move", isPreferred: true, onPress: () => void run().catch(failed) },
        ]);
        return undefined;
      })
      .catch(failed);
  };
}
