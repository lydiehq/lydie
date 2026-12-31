// What other people say: the inbox, and the comments of a page.
import type {
  CommentsAction,
  CommentsState,
  CommentsThread,
  InboxAction,
  InboxState,
  SeedStep,
  Step,
} from "@lydie/contract/screens";

import {
  asChange,
  change,
  lives,
  made,
  page,
  pageIds,
  run,
  sync,
  teamspace,
  WORKSPACE,
  writtenScript,
} from "./written.ts";
import type { WrittenScript } from "./written.ts";

const P = pageIds("Plan", "Theirs", "Tasks", "Row", "Owner");
const S = pageIds(
  "s1",
  "s2",
  "s3",
  "s4",
  "s5",
  "s6",
  "s7",
  "s8",
  "s9",
  "s10",
  "first",
  "second",
  "answer",
  "old",
);
const names = {
  [P.Plan]: "Plan",
  [P.Theirs]: "Theirs",
  [P.Row]: "Row",
  [S.first]: "first",
  [S.second]: "second",
  [S.answer]: "answer",
  [S.old]: "old",
};
const people = { u1: "Ada", u2: "Ben" };
const hosted = { me: "u1", hosted: true, names: people };
const full: Step = { do: "fail", what: "writes", message: "The disk is full" };
const release: Step = { do: "release" };

type Said = { on: string; by?: string; at: string; body: string; to?: string; more?: object };
const says = (id: string, { on, by = "u2", at, body, to, more = {} }: Said) =>
  sync("threads", id, {
    workspace_id: WORKSPACE,
    document_id: on,
    parent_id: to ?? null,
    kind: "comment",
    body,
    created_at: at,
    updated_at: at,
    created_by: by,
    ...more,
  });
const by = (id: string, user: string) => sync("documents", id, { created_by: user });

// ---

export function readInbox({ phase, message, canReadAll, offer, items }: InboxState): string[] {
  return [
    `Inbox${canReadAll ? " [read all]" : ""}`,
    ...(phase === "loading" ? ["(loading)"] : message ? [`(${message})`] : []),
    ...(offer ? [`! ${offer.text} [${offer.button}]`] : []),
    ...items.map(
      ({ title, text, when, read }) =>
        `${read ? "" : "• "}${title}${text ? `: ${text}` : ""} (${when})`,
    ),
  ];
}

const inbox = (action: InboxAction): Step => ({ do: "dispatch", action });
const NOTHING = "(Replies to you, comments on your pages and what you are assigned to show here.)";
const pages = [
  page(P.Plan, "Plan"),
  by(P.Plan, "u1"),
  page(P.Theirs, "Theirs"),
  by(P.Theirs, "u2"),
];
const ON = { ...hosted, notifications: "on" };

export const inboxScripts: WrittenScript[] = [
  writtenScript("inbox", "news", "what is said to someone as it comes, opened and read", {
    context: ON,
    names,
    seed: [...pages, says(S.old, { on: P.Plan, at: "2026-11-01T08:00:00Z", body: "Before" })],
    // Nothing that was there before this device looked is news.
    start: ["Inbox", "Ben commented on Plan: Before (Nov 1)"],
    steps: [
      [
        asChange(says(S.first, { on: P.Plan, at: "2027-01-05T11:58:00Z", body: "Which\n day?" })),
        [
          "Inbox [read all]",
          "• Ben commented on Plan: Which day? (2 min)",
          "Ben commented on Plan: Before (Nov 1)",
        ],
      ],
      [
        asChange(
          says(S.second, {
            on: P.Plan,
            at: "2027-01-05T11:59:40Z",
            by: "agent:claude-code:s1:u2",
            body: "Friday",
            to: S.first,
          }),
        ),
        [
          "Inbox [read all]",
          "• Claude Code, for Ben replied on Plan: Friday (now)",
          "• Ben commented on Plan: Which day? (2 min)",
          "Ben commented on Plan: Before (Nov 1)",
        ],
      ],
      [inbox({ type: "pressItem", item: S.second }), undefined, ["preparePage Plan"]],
      [
        inbox({ type: "openItem", item: S.second }),
        [
          "Inbox [read all]",
          "Claude Code, for Ben replied on Plan: Friday (now)",
          "• Ben commented on Plan: Which day? (2 min)",
          "Ben commented on Plan: Before (Nov 1)",
        ],
        ["openPage Plan first"],
      ],
      [
        inbox({ type: "readAll" }),
        [
          "Inbox",
          "Claude Code, for Ben replied on Plan: Friday (now)",
          "Ben commented on Plan: Which day? (2 min)",
          "Ben commented on Plan: Before (Nov 1)",
        ],
      ],
      // Their page, which they talk about among themselves.
      [asChange(says(S.answer, { on: P.Theirs, at: "2027-01-05T11:59:50Z", body: "Not for Ada" }))],
    ],
  }),
  writtenScript("inbox", "assigned", "a row someone was put on, which has no comment to show", {
    context: ON,
    names,
    seed: [
      run("database.create", { workspaceId: WORKSPACE, id: P.Tasks, title: "Tasks" }),
      run("database.addProperty", {
        databaseId: P.Tasks,
        id: P.Owner,
        name: "Owner",
        type: "person",
      }),
      run("database.createRow", { databaseId: P.Tasks, id: P.Row, title: "Row" }),
    ],
    start: ["Inbox", NOTHING],
    steps: [
      [
        asChange(
          sync("documents", P.Row, {
            title: "",
            properties: JSON.stringify({ Owner: ["u1"] }),
            updated_by: "u2",
            updated_at: "2027-01-04T10:00:00Z",
          }),
        ),
        ["Inbox [read all]", "• You are Owner on Untitled (1 d)"],
      ],
      [
        inbox({ type: "openItem", item: `${P.Row}:${P.Owner}` }),
        ["Inbox", "You are Owner on Untitled (1 d)"],
        ["openPage Row"],
      ],
    ],
  }),
  writtenScript("inbox", "offer", "notifications offered, refused and turned on", {
    context: { ...hosted, notifications: "off" },
    names,
    seed: [],
    start: [
      "Inbox",
      NOTHING,
      "! Get a notification when someone replies to you or comments on your pages. [Turn on notifications]",
    ],
    steps: [
      [
        inbox({ type: "pressOffer" }),
        undefined,
        ["turnOnNotifications Notifications could not be turned on"],
      ],
      [
        { do: "context", set: { notifications: "denied" } },
        ["Inbox", NOTHING, "! Notifications are turned off for Lydie in Settings. [Open Settings]"],
      ],
      [
        inbox({ type: "pressOffer" }),
        undefined,
        ["openSettings Notifications could not be turned on"],
      ],
      [{ do: "context", set: { notifications: "on" } }, ["Inbox", NOTHING]],
      [inbox({ type: "pressOffer" })],
    ],
  }),
  writtenScript("inbox", "local", "the notes on this device, where nobody else is", {
    context: { me: null, hosted: false, names: {}, notifications: "off" },
    names,
    seed: [],
    start: ["Inbox", "(The notes on this device have no comments.)"],
    steps: [],
  }),
  writtenScript("inbox", "loading", "nothing until the workspace has come", {
    context: { ...ON, awaitingFirstSync: true },
    names,
    seed: [...pages, says(S.old, { on: P.Plan, at: "2026-11-01T08:00:00Z", body: "Before" })],
    start: ["Inbox", "(loading)"],
    steps: [
      [
        { do: "context", set: { awaitingFirstSync: false } },
        ["Inbox", "Ben commented on Plan: Before (Nov 1)"],
      ],
    ],
  }),
];

// ---

export function readComments(state: CommentsState): string[] {
  const { phase, passage, compose, threads, message, resolved } = state;
  const field = (label: string, text: string, canSend: boolean, busy: boolean) =>
    `[${text || label}]${busy ? " …" : canSend ? " send" : ""}`;
  const words = ({ text, edit }: Pick<CommentsThread, "text" | "edit">) =>
    edit ? field(edit.label, edit.text, edit.canSend, edit.busy) : text;
  const thread = (each: CommentsThread) => [
    ...(each.passage ? [`> ${each.passage}${each.passageGone ? " (gone)" : ""}`] : []),
    `${each.by} (${each.when}): ${words(each)}`,
    ...each.replies.map((reply) => {
      const can = [reply.canEdit && "edit", reply.canDelete && "delete"].filter(Boolean).join(", ");
      return `  ${reply.by} (${reply.when}): ${words(reply)}${can ? ` [${can}]` : ""}`;
    }),
    ...(each.replyCount ? [`  ${each.replyCount}`] : []),
    ...(each.reply
      ? [`  ${field(each.reply.label, each.reply.text, each.reply.canSend, each.reply.busy)}`]
      : []),
    ...(each.resolve || each.canDelete
      ? [
          `  ${[each.resolve, each.canEdit && "Edit", each.canDelete && "Delete"].filter(Boolean).join(", ")}`,
        ]
      : []),
  ];
  return [
    ...(phase === "ready" ? [] : [`(${phase})`]),
    ...(passage ? [`“${passage}”`] : []),
    ...(compose ? [field(compose.label, compose.text, compose.canSend, compose.busy)] : []),
    ...threads.flatMap(thread),
    ...(message ? [`(${message})`] : []),
    ...(resolved
      ? [
          `# ${resolved.label}${resolved.canToggle ? "" : " (stays)"}`,
          ...resolved.threads.flatMap(thread),
        ]
      : []),
  ];
}

const comments = (action: CommentsAction): Step => ({ do: "dispatch", action });
const own = (level: "view" | "comment" | "edit" | "full"): SeedStep[] => [
  teamspace("t1", "General", true),
  page(P.Plan, "Plan"),
  ...lives(P.Plan, { teamspace: "t1" }, level),
];
const said = [
  says(S.first, { on: P.Plan, at: "2027-01-05T10:00:00Z", body: "Which day?" }),
  says(S.answer, {
    on: P.Plan,
    at: "2027-01-05T11:00:00Z",
    by: "u1",
    body: "Friday",
    to: S.first,
  }),
];
const old = says(S.old, {
  on: P.Plan,
  at: "2026-12-01T08:00:00Z",
  body: "Done?",
  more: { resolved_at: "2026-12-02T08:00:00Z", resolved_by: "u2" },
});
const of = (thread?: string) => JSON.stringify({ page: P.Plan, ...(thread ? { thread } : {}) });
const FIELD = "[Comment on this page]";

export const commentsScripts: WrittenScript[] = [
  writtenScript("comments", "threads", "read, answered, resolved, deleted and brought back", {
    context: hosted,
    names: { ...names, [made(1)]: "new page 1" },
    open: of(),
    seed: [...own("full"), ...said],
    start: [FIELD, "Ben (2 h): Which day?", "  1 reply"],
    steps: [
      [
        comments({ type: "openThread", thread: S.first }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): Friday [edit, delete]",
          "  [Reply]",
          "  Resolve, Delete",
        ],
      ],
      [
        comments({ type: "typeComment", thread: S.first, text: "Or Monday " }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): Friday [edit, delete]",
          "  [Or Monday ] send",
          "  Resolve, Delete",
        ],
      ],
      [full],
      // What is written stays until it is saved.
      [
        comments({ type: "sendComment", thread: S.first }),
        undefined,
        ["toast error The comment could not be saved: The disk is full"],
      ],
      [release],
      [
        comments({ type: "sendComment", thread: S.first }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): Friday [edit, delete]",
          "  You (now): Or Monday [edit, delete]",
          "  [Reply]",
          "  Resolve, Delete",
        ],
      ],
      [
        comments({ type: "deleteComment", comment: S.answer }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (now): Or Monday [edit, delete]",
          "  [Reply]",
          "  Resolve, Delete",
        ],
        ["deleted answer Reply deleted Undo"],
      ],
      [
        comments({ type: "undoDelete", comment: S.answer }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): Friday [edit, delete]",
          "  You (now): Or Monday [edit, delete]",
          "  [Reply]",
          "  Resolve, Delete",
        ],
      ],
      [
        comments({ type: "resolveThread", thread: S.first }),
        [FIELD, "(No open comments)", "# Show resolved (1)"],
      ],
      // It is still the open one, with nothing to answer.
      [
        comments({ type: "toggleResolved" }),
        [
          FIELD,
          "(No open comments)",
          "# Resolved",
          "Ben (2 h): Which day?",
          "  You (1 h): Friday [edit, delete]",
          "  You (now): Or Monday [edit, delete]",
          "  Reopen, Delete",
        ],
      ],
      [
        comments({ type: "deleteComment", comment: S.first }),
        [FIELD, "(No open comments)"],
        ["deleted first Comment deleted Undo"],
      ],
    ],
  }),
  writtenScript("comments", "edit", "what the person said, said better", {
    context: hosted,
    names,
    open: of(S.first),
    seed: [...own("comment"), ...said],
    start: [
      FIELD,
      "Ben (2 h): Which day?",
      "  You (1 h): Friday [edit, delete]",
      "  [Reply]",
      "  Resolve",
    ],
    steps: [
      // What somebody else said is theirs.
      [comments({ type: "editComment", comment: S.first })],
      [
        comments({ type: "editComment", comment: S.answer }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): [Friday] send [delete]",
          "  [Reply]",
          "  Resolve",
        ],
      ],
      [
        comments({ type: "typeEdit", comment: S.answer, text: "Friday noon" }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): [Friday noon] send [delete]",
          "  [Reply]",
          "  Resolve",
        ],
      ],
      [full],
      // What is written stays until it is saved.
      [
        comments({ type: "saveEdit", comment: S.answer }),
        undefined,
        ["toast error The comment could not be changed: The disk is full"],
      ],
      [release],
      [
        comments({ type: "saveEdit", comment: S.answer }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): Friday noon [edit, delete]",
          "  [Reply]",
          "  Resolve",
        ],
      ],
      [
        comments({ type: "editComment", comment: S.answer }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): [Friday noon] send [delete]",
          "  [Reply]",
          "  Resolve",
        ],
      ],
      [
        comments({ type: "cancelEdit", comment: S.answer }),
        [
          FIELD,
          "Ben (2 h): Which day?",
          "  You (1 h): Friday noon [edit, delete]",
          "  [Reply]",
          "  Resolve",
        ],
      ],
    ],
  }),
  writtenScript("comments", "undo-refused", "a reply that went with its page is not brought back", {
    context: hosted,
    names,
    open: of(S.first),
    seed: [...own("full"), ...said],
    start: [
      FIELD,
      "Ben (2 h): Which day?",
      "  You (1 h): Friday [edit, delete]",
      "  [Reply]",
      "  Resolve, Delete",
    ],
    steps: [
      [
        comments({ type: "deleteComment", comment: S.answer }),
        [FIELD, "Ben (2 h): Which day?", "  [Reply]", "  Resolve, Delete"],
        ["deleted answer Reply deleted Undo"],
      ],
      // The toast goes and nothing happens. A screen reader's stays longer.
      [{ do: "wait", ms: 6000 }],
      // Nobody comments on a page in the trash.
      [change("doc.delete", { id: P.Plan }), ["Ben (2 h): Which day?"]],
      [change("doc.purge", { id: P.Plan }), ["(No open comments)"]],
      [
        comments({ type: "undoDelete", comment: S.answer }),
        undefined,
        ["toast error The comment could not be brought back: It is no longer here."],
      ],
    ],
  }),
  writtenScript("comments", "yours", "what is the person's own, and a whole comment brought back", {
    context: hosted,
    names,
    open: of(S.first),
    seed: [
      ...own("comment"),
      says(S.first, { on: P.Plan, at: "2027-01-05T10:00:00Z", by: "u1", body: "Which day?" }),
      says(S.answer, {
        on: P.Plan,
        at: "2027-01-05T11:00:00Z",
        by: "agent:claude-code:s1:u1",
        body: "Friday",
        to: S.first,
      }),
      says(S.second, {
        on: P.Plan,
        at: "2027-01-05T11:30:00Z",
        by: "agent:claude-code:s1:u2",
        body: "Or Monday",
        to: S.first,
      }),
    ],
    // Someone who may only comment deletes what is theirs, and what was said for them.
    start: [
      FIELD,
      "You (2 h): Which day?",
      "  Claude Code, for you (1 h): Friday [delete]",
      "  Claude Code, for Ben (30 min): Or Monday",
      "  [Reply]",
      "  Resolve, Edit, Delete",
    ],
    steps: [
      [comments({ type: "deleteComment", comment: S.second })],
      [
        comments({ type: "deleteComment", comment: S.first }),
        [FIELD, "(No open comments)"],
        ["deleted first Comment deleted Undo"],
      ],
      [
        comments({ type: "undoDelete", comment: S.first }),
        [
          FIELD,
          "You (2 h): Which day?",
          "  Claude Code, for you (1 h): Friday [delete]",
          "  Claude Code, for Ben (30 min): Or Monday",
          "  [Reply]",
          "  Resolve, Edit, Delete",
        ],
      ],
      // Offered once.
      [comments({ type: "undoDelete", comment: S.first })],
    ],
  }),
  writtenScript("comments", "new", "a comment about a passage, one tap for one comment", {
    context: {
      ...hosted,
      view: { draft: { quote: "on\nFriday", prefix: "", suffix: "" } },
    },
    names,
    open: of(),
    seed: own("full"),
    start: ["“on Friday”", "[Add a comment]", "(No open comments)"],
    steps: [
      [comments({ type: "sendComment" })],
      [
        comments({ type: "typeComment", text: "Sure?" }),
        ["“on Friday”", "[Sure?] send", "(No open comments)"],
      ],
      [{ do: "hold", what: "writes" }],
      [comments({ type: "sendComment" }), ["“on Friday”", "[Sure?] …", "(No open comments)"]],
      [comments({ type: "sendComment" })],
      [release, [FIELD, "> on Friday", "You (now): Sure?", "  [Reply]", "  Resolve, Edit, Delete"]],
      [
        { do: "context", set: { view: { unplaced: "all" } } },
        [FIELD, "> on Friday (gone)", "You (now): Sure?", "  [Reply]", "  Resolve, Edit, Delete"],
      ],
    ],
  }),
  writtenScript("comments", "access", "who may only comment, and who may only read", {
    context: hosted,
    names,
    open: of(S.first),
    seed: [...own("comment"), ...said],
    start: [
      FIELD,
      "Ben (2 h): Which day?",
      "  You (1 h): Friday [edit, delete]",
      "  [Reply]",
      "  Resolve",
    ],
    steps: [
      [
        asChange(lives(P.Plan, { teamspace: "t1" }, "view")[1]!),
        ["Ben (2 h): Which day?", "  You (1 h): Friday"],
      ],
    ],
  }),
  writtenScript("comments", "resolved", "opened for a resolved one, which stays in sight", {
    context: hosted,
    names,
    open: of(S.old),
    seed: [...own("full"), old],
    start: [
      FIELD,
      "(No open comments)",
      "# Resolved (stays)",
      "Ben (Dec 1): Done?",
      "  Reopen, Delete",
    ],
    steps: [
      [
        comments({ type: "resolveThread", thread: S.old }),
        [FIELD, "Ben (Dec 1): Done?", "  [Reply]", "  Resolve, Delete"],
      ],
    ],
  }),
];
