import { z } from "zod";

import { defineOperation, defineQuery } from "../define.ts";
import { Uuid, WorkspaceId } from "../entities.ts";
import { Favorite } from "../favorite.ts";

const MCP_NONE = "Favorites are a person's own shortcuts in the app's sidebar.";

export const favoriteAdd = defineOperation({
  id: "favorite.add",
  summary: "Add a document to favorites",
  description:
    "Adds a document to the caller's own favorites, after the ones already there. Adding one " +
    "that is a favorite already changes nothing.",
  input: z.object({
    documentId: Uuid,
    id: Uuid.optional().describe(
      "Client-minted id; favorites are listed in id order. Generated when omitted.",
    ),
  }),
  output: Favorite,
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  rest: { method: "PUT", path: "/documents/{documentId}/favorite" },
  mcp: { none: MCP_NONE },
  cli: { command: ["favorite", "add"], args: ["documentId"] },
});

export const favoriteRemove = defineOperation({
  id: "favorite.remove",
  summary: "Remove a document from favorites",
  input: z.object({ documentId: Uuid }),
  output: z.object({ documentId: Uuid, removed: z.boolean() }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  rest: { method: "DELETE", path: "/documents/{documentId}/favorite" },
  mcp: { none: MCP_NONE },
  cli: { command: ["favorite", "rm"], args: ["documentId"] },
});

export const favoriteList = defineQuery({
  id: "favorite.list",
  summary: "List favorites",
  description:
    "The caller's favorites in a workspace, in the order they were added. Documents in the " +
    "trash are included; they return to the sidebar when restored.",
  input: z.object({ workspaceId: WorkspaceId }),
  output: z.object({ favorites: z.array(Favorite) }),
  scopes: ["docs:read"],
  rest: { method: "GET", path: "/workspaces/{workspaceId}/favorites" },
  mcp: { none: MCP_NONE },
  cli: { command: ["favorite", "ls"], args: ["workspaceId"] },
});
