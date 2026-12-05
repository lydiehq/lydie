import { Avatar } from "@lydie/ui";
import type { CSSProperties } from "react";

import { useQuerySelect, useWorkspace } from "./react.tsx";

type Props = {
  userId: string;
  // A picture the caller already has; else the member row's.
  image?: string | null | undefined;
  size?: number;
  className?: string | undefined;
  style?: CSSProperties | undefined;
};

// A person by user id, with their picture from the synced member rows. Plugins draw people with
// this rather than `Avatar`, whose picture is easy to forget (lint rule `lydie/person-avatar`).
export function PersonAvatar({ userId, image, size = 32, className, style }: Props) {
  const picture = useMemberImage(userId);
  return (
    <Avatar
      seed={userId}
      image={image || picture}
      size={size}
      className={className}
      style={style}
    />
  );
}

// A member's picture, live (null in local mode, and for someone not among the members you see).
export function useMemberImage(userId: string): string | null {
  const { workspaceId } = useWorkspace();
  return useQuerySelect(
    "workspace.members",
    { workspaceId },
    (state) =>
      state.data.find((m) => m.workspaceId === workspaceId && m.userId === userId)?.userImage ??
      null,
  );
}
