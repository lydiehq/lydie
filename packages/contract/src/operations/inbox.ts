import { z } from "zod";

import { CaptureType } from "../capture.ts";
import { defineOperation, defineQuery } from "../define.ts";
import { Properties, Uuid, WorkspaceId } from "../entities.ts";

// The longest body a capture may have (a long video's transcript can come close).
export const CAPTURE_MARKDOWN_MAX = 200_000;

export const MAX_CAPTURE_ATTACHMENTS = 20;

// Refinements, not a schema of its own: the JSON Schema keeps its reference to Properties, which
// the agent tool list has room for.
const CaptureProperties = Properties.refine(
  (p) => Object.keys(p).length <= 32,
  "At most 32 properties",
)
  .refine(
    (p) => Object.keys(p).every((key) => key.length <= 100),
    "A property's key can be at most 100 characters",
  )
  .refine(
    (p) =>
      Object.values(p)
        .flat()
        .every((value) => typeof value !== "string" || value.length <= 2000),
    "A property's text can be at most 2,000 characters",
  )
  .refine(
    (p) => Object.values(p).every((value) => !Array.isArray(value) || value.length <= 50),
    "A property's list can have at most 50 items",
  );

// A file of a titled capture, its bytes already stored under their SHA-256.
export const CaptureAttachment = z
  .object({
    filename: z.string().trim().min(1).max(255),
    contentType: z.string().min(1).max(255),
    size: z.number().int().min(0),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, "Expected a lowercase hex SHA-256"),
  })
  .meta({ id: "CaptureAttachment" });
export type CaptureAttachment = z.infer<typeof CaptureAttachment>;

// The inbox: a top-level page (named "Inbox" unless the caller names another) that quick capture,
// the web clipper and automations add to. Its own scope, inbox:write, lets a token add to it,
// and to collections set to take clips, without changing anything else.
//
// A titled capture makes the inbox a collection, the first time, with the properties below; its
// pages are the rows and its own text (the untitled captures) stays above the views.
export const inboxCapture = defineOperation({
  id: "inbox.capture",
  summary: "Add to the inbox",
  description:
    "Adds to the workspace's inbox, a top-level page named Inbox (made when missing). Without a " +
    "title the text is appended as a list item, after `time` when given. With a title it becomes " +
    "a page in the inbox (then a collection), with `url` as its Link, `type` as its Type and " +
    "`attachments` as its files (stored first; hosted: POST " +
    "/workspaces/{workspaceId}/inbox/uploads). A typed one goes to the collection set to take " +
    "that type of web clip, if any. inbox:write alone reaches only the inbox and those. Returns " +
    "ids and where it went.",
  input: z
    .object({
      workspaceId: WorkspaceId,
      markdown: z.string().trim().min(1).max(CAPTURE_MARKDOWN_MAX),
      title: z.string().trim().min(1).max(255).optional(),
      id: Uuid.optional().describe(
        "The id of the page a titled capture makes, minted by the caller. Sent again after a lost " +
          "answer, it returns that page and adds nothing.",
      ),
      url: z
        .url({ protocol: /^https?$/ })
        .max(4096)
        .optional(),
      type: CaptureType.optional().describe("What a titled capture is (its Type property)."),
      properties: CaptureProperties.optional().describe(
        "More properties, by frontmatter key (e.g. Site, Author, Published): at most 32, text up " +
          "to 2,000 characters, lists up to 50 items.",
      ),
      attachments: z
        .array(CaptureAttachment)
        .max(MAX_CAPTURE_ATTACHMENTS)
        .refine(
          (files) => new Set(files.map((f) => f.filename.toLowerCase())).size === files.length,
          "Filenames must be unique within a capture",
        )
        .optional()
        .describe("Files whose bytes are stored. The text shows one with `![[<filename>]]`."),
      time: z
        .string()
        .regex(/^\d{2}:\d{2}$/)
        .optional()
        .describe("Local time of the capture (HH:mm), shown before an appended item."),
      inbox: z.string().trim().min(1).max(255).default("Inbox").describe("The inbox page's title."),
      route: z.boolean().default(true).describe("false: always the inbox."),
    })
    .refine((v) => !v.attachments?.length || v.title !== undefined, {
      message: "Attachments need a title: only a titled capture makes a page to hold them",
      path: ["attachments"],
    })
    .refine((v) => v.id === undefined || v.title !== undefined, {
      message: "An id needs a title: only a titled capture makes a page",
      path: ["id"],
    }),
  output: z.object({
    inboxId: Uuid,
    // The page made for a titled capture, else the inbox itself.
    documentId: Uuid,
    created: z.boolean().describe("A titled capture made a page of its own."),
    // The inbox, or the collection that took the clip (then `inboxId` is its id too).
    destination: z.object({ id: Uuid, title: z.string() }).optional(),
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

// What the web clipper shows before saving: which collection each type of clip would land in.
// Readable with inbox:write alone, and all such a token can read: a collection's name.
export const inboxDestinations = defineQuery({
  id: "inbox.destinations",
  summary: "Where web clips land",
  description:
    "Lists the collections that take a type of web clip (set in a collection's settings): the " +
    "type, the collection's id and its title. A type that is not listed lands in the inbox.",
  input: z.object({ workspaceId: WorkspaceId }),
  output: z.object({
    destinations: z.array(z.object({ type: CaptureType, id: Uuid, title: z.string() })),
  }),
  scopes: ["inbox:write"],
  rest: { method: "GET", path: "/workspaces/{workspaceId}/inbox/destinations" },
  mcp: { none: "For the web clipper; add_to_inbox says where a capture went." },
  cli: { command: ["inbox", "destinations"], args: ["workspaceId"] },
});
