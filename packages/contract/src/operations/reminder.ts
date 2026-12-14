import { z } from "zod";

import { defineOperation, defineQuery } from "../define.ts";
import { Uuid, WorkspaceId } from "../entities.ts";
import { Reminder } from "../reminder.ts";

const MCP_NONE =
  "Reminders are written in documents: an agent sets, moves or removes one by editing the text.";

export const reminderList = defineQuery({
  id: "reminder.list",
  summary: "List reminders",
  description:
    "The caller's reminders in a workspace, soonest first. A reminder is written in a document " +
    "as a link, `[Fri 20 Dec 2026, 09:00](lydie:remind/2026-12-20T09:00+01:00)`: to set, move " +
    "or remove one, edit the document. One that is past and not dismissed is due.",
  input: z.object({
    workspaceId: WorkspaceId,
    includeDismissed: z.boolean().default(false),
  }),
  output: z.object({ reminders: z.array(Reminder) }),
  scopes: ["docs:read"],
  rest: { method: "GET", path: "/workspaces/{workspaceId}/reminders" },
  mcp: { none: MCP_NONE },
  cli: { command: ["reminder", "ls"], args: ["workspaceId"] },
});

export const reminderDismiss = defineOperation({
  id: "reminder.dismiss",
  summary: "Dismiss a reminder",
  description:
    "Marks one of the caller's reminders as dealt with, or brings it back with `dismissed: " +
    "false`. The document is not changed.",
  input: z.object({ id: Uuid, dismissed: z.boolean().default(true) }),
  output: Reminder,
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  rest: { method: "PUT", path: "/reminders/{id}/dismissed" },
  mcp: { none: MCP_NONE },
  cli: { command: ["reminder", "dismiss"], args: ["id"] },
});
