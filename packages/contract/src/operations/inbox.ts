import { z } from "zod";

import { defineOperation } from "../define.ts";
import { Properties, Uuid, WorkspaceId } from "../entities.ts";

// What a titled capture is: the web clipper's kinds of page. The inbox's Type property offers
// these options; a capture without a type leaves it empty.
export const CAPTURE_TYPES = ["article", "selection", "bookmark", "recipe", "video"] as const;
export const CaptureType = z.enum(CAPTURE_TYPES).meta({ id: "CaptureType" });
export type CaptureType = z.infer<typeof CaptureType>;

// The longest body a capture may have (a long video's transcript can come close).
export const CAPTURE_MARKDOWN_MAX = 200_000;

// The inbox: a top-level page (named "Inbox" unless the caller names another) that quick capture,
// the web clipper and automations add to. Its own scope, inbox:write, lets a token add to it
// without reading or changing anything else.
//
// A titled capture makes the inbox a collection, the first time, with the properties below; its
// pages are the rows and its own text (the untitled captures) stays above the views.
export const inboxCapture = defineOperation({
  id: "inbox.capture",
  summary: "Add to the inbox",
  description:
    "Adds to the workspace's inbox, a top-level page named Inbox that is created when missing. " +
    "Without a title the text is appended to the inbox as a list item (prefixed with `time`, " +
    "e.g. 09:41, when given). With a title it becomes a page inside the inbox, with the text as " +
    "its body, `url` as its Link property, `type` as its Type and `properties` as its other " +
    "properties; the first titled capture turns the inbox into a collection with Link, Type, " +
    "Site and Captured properties (unless it was a collection once and was turned back into a " +
    "page). Needs only the inbox:write scope, so a capture-only token (a web clipper, an " +
    "automation) cannot read or change anything else. Returns ids only, never content.",
  input: z.object({
    workspaceId: WorkspaceId,
    markdown: z.string().trim().min(1).max(CAPTURE_MARKDOWN_MAX),
    title: z.string().trim().min(1).max(255).optional(),
    url: z
      .url({ protocol: /^https?$/ })
      .max(4096)
      .optional(),
    type: CaptureType.optional().describe("What a titled capture is (its Type property)."),
    properties: Properties.refine((p) => Object.keys(p).length <= 32, "At most 32 properties")
      .optional()
      .describe(
        "More properties of a titled capture, by frontmatter key (e.g. Site, Author, " +
          "Published). Link and Type come from `url` and `type`.",
      ),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional()
      .describe("Local time of the capture (HH:mm), shown before an appended item."),
    inbox: z.string().trim().min(1).max(255).default("Inbox").describe("The inbox page's title."),
  }),
  output: z.object({
    inboxId: Uuid,
    // The page made for a titled capture, else the inbox itself.
    documentId: Uuid,
    created: z.boolean().describe("A titled capture made a page of its own."),
  }),
  scopes: ["inbox:write"],
  destructive: false,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/workspaces/{workspaceId}/inbox" },
  mcp: { name: "add_to_inbox", title: "Add to inbox", outputSchema: true },
  cli: { command: ["inbox", "add"], args: ["workspaceId", "markdown"] },
});
