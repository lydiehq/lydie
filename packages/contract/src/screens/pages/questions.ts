import type { z } from "zod";

// Questions a screen asks before it goes on, and the moves that ask them.
import type { ToastStyle } from "../schema.ts";
import { movePage, moveReads, moveToSection } from "./actions.ts";
import type { PagePorts } from "./actions.ts";
import type { Placement } from "./arrange.ts";
import { checkMove, teamspaceName } from "./move-rule.ts";

type Confirm = {
  type: "confirm";
  ask: string;
  message: string;
  detail: string | null;
  confirm: string;
  destructive: boolean;
};
type Toast = {
  type: "toast";
  style: z.output<typeof ToastStyle>;
  message: string;
  detail: string | null;
};

export const failed =
  (send: (effect: Toast) => void, message: string) =>
  (error: unknown): void =>
    send({
      type: "toast",
      style: "error",
      message,
      detail: error instanceof Error ? error.message : String(error),
    });

export type Questions = {
  ask(question: Omit<Confirm, "type" | "ask">, yes: () => void): void;
  answer(ask: string, yes: boolean): void;
};

export function createQuestions(send: (effect: Confirm) => void): Questions {
  const open = new Map<string, () => void>();
  let count = 0;
  return {
    ask(question, yes) {
      const ask = String(++count);
      open.set(ask, yes);
      send({ type: "confirm", ask, ...question });
    },
    answer(ask, yes) {
      const run = open.get(ask);
      open.delete(ask);
      if (yes) run?.();
    },
  };
}

export type MoveTo = Placement & {
  // For the top level of another section than the page's own: a teamspace, or null for the private one.
  teamspaceId?: string | null;
};

// Moves a page, and asks first when other people would see it. `onMoved` is called when it is done, not
// when it was called off or refused; `onBusy`, around the work and not while the question stands.
export function createMover(
  ports: PagePorts,
  send: (effect: Toast) => void,
  questions: Questions,
): (
  id: string,
  to: MoveTo,
  on?: { onMoved?: () => void; onBusy?: (busy: boolean) => void },
) => void {
  const fail = failed(send, "Could not move the page");
  return (id, to, { onMoved = () => {}, onBusy = () => {} } = {}) => {
    const { parentId, teamspaceId, ...beside } = to;
    const run = async () => {
      if (parentId === null && teamspaceId !== undefined && ports.sendToSection) {
        await moveToSection(ports, id, teamspaceId, beside);
        const name =
          teamspaceId === null
            ? "Private"
            : ((await teamspaceName(moveReads(ports.reads), teamspaceId)) ?? "the teamspace");
        send({ type: "toast", style: "success", message: `Moved to ${name}`, detail: null });
      } else await movePage(ports, id, parentId, beside);
      onMoved();
    };
    const target =
      parentId !== null ? { parentId } : teamspaceId !== undefined ? { teamspaceId } : null;
    const checked =
      target && ports.hosted
        ? checkMove(moveReads(ports.reads), ports.me() ?? "", [id], target)
        : Promise.resolve(null);
    onBusy(true);
    checked
      .then((found) => {
        if (!found) return run();
        if ("refusal" in found) throw new Error(found.refusal);
        // It is looked at again when the answer is yes: access may change while the question stands.
        questions.ask({ ...found.question, confirm: "Move", destructive: false }, () => {
          onBusy(true);
          run()
            .catch(fail)
            .finally(() => onBusy(false));
        });
        return undefined;
      })
      .catch(fail)
      .finally(() => onBusy(false));
  };
}
