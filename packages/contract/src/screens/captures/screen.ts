import { createQuestions, failed } from "../pages/questions.ts";
import { createScreen } from "../screen.ts";
import type { LiveEntry, Screen } from "../screen.ts";
import type { CapturesAction, CapturesEffect, CapturesState } from "./contract.ts";

export type WaitingCapture = {
  id: string;
  // Null: what was shared could not be read.
  title: string | null;
  // The hosted workspace it was to go to; null for the notes on this phone.
  place: string | null;
  reason: string;
};
export type CapturesPorts = {
  queue: LiveEntry<{ busy: boolean; held: readonly WaitingCapture[] }> & {
    drain(): Promise<void>;
    // To the notes on this phone.
    redirect(id: string): Promise<void>;
    discard(id: string): Promise<void>;
  };
};
export type CapturesScreen = Screen<CapturesState, CapturesAction, CapturesEffect>;

const nameOf = ({ title }: WaitingCapture) => title ?? "Shared item";

export function capturesScreen({ queue }: CapturesPorts): CapturesScreen {
  return createScreen<CapturesState, CapturesAction, CapturesEffect>(({ send, changed }) => {
    const questions = createQuestions(send);
    const fails = failed(send, "That did not work");
    const held = () => queue.getSnapshot().held;
    const find = (id: string) => held().find((item) => item.id === id);

    return {
      state() {
        const { busy, held } = queue.getSnapshot();
        return {
          message: held.length > 0 ? null : "Nothing is waiting now.",
          items: held.map((item) => ({
            id: item.id,
            title: nameOf(item),
            reason: item.place ? `For ${item.place}. ${item.reason}` : item.reason,
            redirect: item.place ? "Save on this phone instead" : null,
          })),
          retry: held.length > 0 ? "Try again" : null,
          busy,
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "retry":
            if (held().length > 0 && !queue.getSnapshot().busy) queue.drain().catch(fails);
            return;
          case "redirectItem":
            if (find(action.item)?.place && !queue.getSnapshot().busy)
              queue.redirect(action.item).catch(fails);
            return;
          case "deleteItem": {
            const item = find(action.item);
            if (!item || queue.getSnapshot().busy) return;
            questions.ask(
              {
                message: `Delete “${nameOf(item)}”?`,
                detail: "It was not saved anywhere else in Lydie.",
                confirm: "Delete",
                destructive: true,
              },
              () => void queue.discard(item.id).catch(fails),
            );
            return;
          }
          case "answer":
            questions.answer(action.ask, action.yes);
        }
      },
      connect: () => queue.subscribe(changed),
    };
  });
}
