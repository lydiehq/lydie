import { atLeast } from "./kinds.ts";
import type { Level } from "./kinds.ts";

export const LOG_OPS = ["create", "edit", "delete", "resolve", "reopen"] as const;
export type LogOp = (typeof LOG_OPS)[number];

// What a device appends to a log. The header is in clear because the relay has to find the bytes a
// delete takes away; the payload is opaque to it. `id` names the record and is chosen by the
// device, so a comment can be edited before the relay has numbered it and a record sent twice is
// stored once. `target` is the thread for create, resolve and reopen, the comment for edit and
// delete; a comment's id is the id of the record that created it.
export type LogDraft = { op: LogOp; id: string; target: string; payload: Uint8Array };

// A record as the relay stored it: `level` is the author's when it was accepted.
export type LogRecord = LogDraft & { seq: number; author: string; level: Level; time: number };

// Whether `by` may do `op` to the comment `created` made.
export function mayChange(
  op: "edit" | "delete",
  by: { author: string; level: Level },
  created: { author: string },
): boolean {
  return by.author === created.author || (op === "delete" && atLeast(by.level, "edit"));
}

const NOTHING = new Uint8Array();

// Takes the words of a comment, and of every edit of it, out of `records`. Returns the records that
// held them.
export function redact(records: LogRecord[], comment: string): LogRecord[] {
  const held = records.filter(
    (r) => (r.op === "create" && r.id === comment) || (r.op === "edit" && r.target === comment),
  );
  for (const r of held) r.payload = NOTHING;
  return held;
}

export type Comment = {
  id: string;
  author: string;
  time: number;
  editedAt: number | null;
  payload: Uint8Array;
};
export type Thread = {
  id: string;
  comments: Comment[];
  resolved: { by: string; time: number } | null;
};

// The state of a page's threads, from the stored records alone, so every device that holds the
// same records shows the same threads. A record that breaks a rule is skipped.
export function foldThreads(records: readonly LogRecord[]): Thread[] {
  const threads = new Map<string, Thread>();
  const comments = new Map<string, Comment>();
  const deleted = new Set<string>();
  const seen = new Set<string>();
  for (const r of [...records].sort((a, b) => a.seq - b.seq)) {
    if (seen.has(r.id) || !atLeast(r.level, "comment")) continue;
    seen.add(r.id);
    if (r.op === "create") {
      const { id, author, time, payload } = r;
      const comment = { id, author, time, editedAt: null, payload };
      comments.set(id, comment);
      const thread = threads.get(r.target);
      if (thread) thread.comments.push(comment);
      else threads.set(r.target, { id: r.target, comments: [comment], resolved: null });
    } else if (r.op === "edit" || r.op === "delete") {
      const comment = comments.get(r.target);
      if (!comment || deleted.has(comment.id) || !mayChange(r.op, r, comment)) continue;
      if (r.op === "delete") {
        deleted.add(comment.id);
      } else {
        comment.payload = r.payload;
        comment.editedAt = r.time;
      }
    } else {
      const thread = threads.get(r.target);
      if (thread) thread.resolved = r.op === "resolve" ? { by: r.author, time: r.time } : null;
    }
  }
  return [...threads.values()]
    .map((t) => ({ ...t, comments: t.comments.filter((c) => !deleted.has(c.id)) }))
    .filter((t) => t.comments.length);
}
