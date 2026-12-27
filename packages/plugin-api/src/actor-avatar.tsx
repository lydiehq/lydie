import { Avatar, BotAvatar, LydieAvatar } from "@lydie/ui";
import { useMemo } from "react";

import { useQuery, useWorkspace } from "./react.tsx";
import type { People, WhoAvatar } from "./who.ts";

// A person on paper, an agent on a screen (with whom it worked for, unless `behalf` is false),
// Lydie in its green.
export function ActorAvatar({
  avatar,
  size = 20,
  behalf = true,
}: {
  avatar: WhoAvatar;
  size?: number;
  behalf?: boolean;
}) {
  if (avatar.kind === "person")
    return <Avatar seed={avatar.seed} image={avatar.image} size={size} />;
  if (avatar.kind === "agent") {
    return (
      <BotAvatar
        seed={avatar.seed}
        mark={avatar.mark}
        behalf={behalf ? avatar.behalf : null}
        size={size}
      />
    );
  }
  return <LydieAvatar size={size} />;
}

// The workspace's members as `People`, live.
export function usePeople(): People {
  const { workspaceId } = useWorkspace();
  const { data } = useQuery("workspace.members", { workspaceId });
  return useMemo(
    () =>
      new Map(
        data.map((m) => [
          m.userId,
          { name: m.userName, email: m.userEmail, image: m.userImage, role: m.role },
        ]),
      ),
    [data],
  );
}
