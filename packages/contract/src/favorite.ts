import { z } from "zod";

import { Timestamp, Uuid, WorkspaceId } from "./entities.ts";

// A document the person keeps in their sidebar's Favorites. Each person has their own; the id is a
// version 7 UUID, so favorites sort in the order they were added.
export const Favorite = z
  .object({
    id: Uuid,
    workspaceId: WorkspaceId,
    documentId: Uuid,
    createdAt: Timestamp,
  })
  .meta({ id: "Favorite" });
export type Favorite = z.infer<typeof Favorite>;
