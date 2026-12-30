// What was done, said for a moment, and the way back from it.
import type { z } from "zod";

import { isLydieError } from "../errors.ts";
import type { toast, ToastStyle } from "./schema.ts";
import type { Writer } from "./screen.ts";

export type Toast = z.output<typeof toast>;

const PLAIN_MS = 4000;
// Longer where there is something to read or to decide.
const LONGER_MS = 6000;

type More = { detail?: string | null; undo?: Toast["undo"]; key?: string };

export function toastOf(
  style: z.output<typeof ToastStyle>,
  message: string,
  { detail = null, undo = null, key = `${style} ${message}` }: More = {},
): Toast {
  const durationMs = style === "error" || undo ? LONGER_MS : PLAIN_MS;
  return { type: "toast", style, message, detail, undo, durationMs, key };
}

export const saidWrong = (message: string, error: unknown): Toast =>
  toastOf("error", message, { detail: error instanceof Error ? error.message : String(error) });

export const UNDO = "Undo";

// Of an Effect that is a toast with a button of its own.
export const buttonTiming = (key: string) => ({ durationMs: LONGER_MS, key });

export const WITHOUT_TEXT = toastOf("info", "Made from the template, without its text", {
  detail: "Add it on the web.",
});

// Of a way back that is refused.
export const notBack = (send: (effect: Toast) => void, message: string) => (error: unknown) =>
  send(toastOf("error", message, { detail: whyNot(error) }));

const sentence = (text: string) =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;

// Why the runtime would not: it wraps what stood in the way, for an app that shows its own message.
function whyNot(error: unknown): string {
  const details = isLydieError(error) ? (error.details as { cause?: unknown } | undefined) : null;
  const cause = typeof details?.cause === "string" ? details.cause : null;
  const text = cause ?? (error instanceof Error ? error.message : String(error));
  // The operations name a page by its id.
  if (/\bnot found$/i.test(text)) return "It is no longer here.";
  if (/\bis in the trash\.?$/i.test(text)) return "It is in the trash, or what it was in is.";
  return sentence(text);
}

export const CHANGED_SINCE = "its place was changed again since";

let steps = 0;

// The ways back this screen offered. One stands for as long as the screen is held: how long a toast shows is
// the shell's to say (a screen reader's stays longer), and the store looks again before it takes anything back.
export function createUndo(
  writer: Pick<Writer, "history">,
  send: (effect: Toast) => void,
): {
  // A name for the write, to take back that one and not what was done last.
  step(): string;
  // Says what was done; `back`: a name of a step, or what takes it back.
  offer(message: string, back: string | (() => Promise<void>), key: string): void;
  take(id: string): void;
} {
  const offered = new Map<string, () => Promise<unknown>>();
  let count = 0;
  return {
    step: () => `screen-${++steps}`,
    offer(message, back, key) {
      const { history } = writer;
      const run =
        typeof back === "function" ? back : history && (() => history.undo("default", back));
      if (!run) {
        send(toastOf("success", message, { key }));
        return;
      }
      const step = String(++count);
      offered.set(step, run);
      send(toastOf("success", message, { undo: { step, label: UNDO }, key }));
    },
    take(id) {
      const run = offered.get(id);
      if (!run) return;
      offered.delete(id);
      run().catch(notBack(send, "Could not undo"));
    },
  };
}
