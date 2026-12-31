// The comments of a page, in a sheet over it. Which one is open is marked in the text meanwhile.
import { z } from "zod";

import { act, maybe, named, SheetPhase, toast, toastTiming } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const CommentsField = named(
  "CommentsField",
  z.object({
    label: z.string(),
    button: z.string(),
    text: z.string().describe("What is written, until it is saved."),
    canSend: z.boolean(),
    busy: z.boolean(),
  }),
);
export type CommentsField = z.output<typeof CommentsField>;

const message = {
  id: z.string(),
  by: z.string(),
  author: maybe(z.string()).describe(
    "Who that is, as stored (a user's id, or `agent:…`), for a picture.",
  ),
  when: z.string(),
  at: maybe(z.string()).describe("The same moment, as a timestamp."),
  text: z.string(),
  canEdit: z.boolean().describe("`editComment`."),
  edit: maybe(CommentsField).describe("While its text is being changed: in place of the text."),
  canDelete: z.boolean(),
};

export const CommentsThread = named(
  "CommentsThread",
  z.object({
    ...message,
    open: z.boolean().describe("With every reply and what can be done; closed, the first message."),
    passage: maybe(z.string()).describe("Of the text, that it is about."),
    passageGone: z.boolean().describe("That passage is no longer in the page."),
    replies: z.array(named("CommentsReply", z.object(message))).describe("While it is open."),
    replyCount: maybe(z.string()).describe("While it is closed: how many there are, in words."),
    reply: maybe(CommentsField),
    resolve: maybe(z.string()).describe("What the button says: `resolveThread`."),
  }),
);
export type CommentsThread = z.output<typeof CommentsThread>;

export const CommentsState = named(
  "CommentsState",
  z.object({
    phase: SheetPhase,
    passage: maybe(z.string()).describe("What a new comment is about."),
    compose: maybe(CommentsField).describe("Null: this person may not comment."),
    threads: z.array(CommentsThread),
    message: maybe(z.string()).describe("Where there are none, or they could not be read."),
    resolved: maybe(
      named(
        "CommentsResolved",
        z.object({
          label: z.string(),
          shown: z.boolean(),
          canToggle: z.boolean().describe("One of them was asked for: they stay."),
          threads: z.array(CommentsThread),
        }),
      ),
    ),
  }),
);
export type CommentsState = z.output<typeof CommentsState>;

const field = { thread: maybe(z.string()).describe("Null: a comment of its own.") };

export const CommentsAction = named(
  "CommentsAction",
  z.discriminatedUnion("type", [
    act("openThread", { thread: z.string() }),
    act("toggleResolved", {}),
    act("typeComment", { ...field, text: z.string() }),
    act("sendComment", { ...field }),
    act("editComment", { comment: z.string().describe("A thread, or a reply.") }),
    act("typeEdit", { comment: z.string(), text: z.string() }),
    act("saveEdit", { comment: z.string() }),
    act("cancelEdit", { comment: z.string() }),
    act("resolveThread", { thread: z.string() }),
    act("deleteComment", { comment: z.string().describe("A thread, or a reply.") }),
    // From the toast that offered it, which can outlast the sheet.
    act("undoDelete", { comment: z.string() }),
  ]),
);
export type CommentsAction = z.input<typeof CommentsAction>;

export const CommentsEffect = named(
  "CommentsEffect",
  z.discriminatedUnion("type", [
    act("deleted", {
      comment: z.string(),
      message: z.string(),
      undo: z.string(),
      ...toastTiming,
    }).describe("A toast with a button, which is the action `undoDelete`."),
    toast,
  ]),
);
export type CommentsEffect = z.output<typeof CommentsEffect>;

export const commentsContract = {
  name: "comments",
  version: 1,
  state: CommentsState,
  action: CommentsAction,
  effect: CommentsEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
