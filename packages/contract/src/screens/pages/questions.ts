// Questions a screen asks before it goes on, and the moves that ask them.
import { CHANGED_SINCE, saidWrong } from "../toast.ts";
import type { createUndo, Toast } from "../toast.ts";
import { movePage, moveReads, moveToSection, UNTITLED } from "./actions.ts";
import type { PagePorts } from "./actions.ts";
import { nextBeside } from "./arrange.ts";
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
export const failed =
  (send: (effect: Toast) => void, message: string) =>
  (error: unknown): void =>
    send(saidWrong(message, error));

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

async function placeName({ reads }: Pick<PagePorts, "reads">, id: string | null) {
  if (id === null) return "the top level";
  return (await reads.once("page", { id }))[0]?.document.title || UNTITLED;
}

// Only the server puts a page in another section, so that is no step of this device's history.
async function wayBack(
  ports: PagePorts,
  id: string,
  to: string | null,
): Promise<() => Promise<void>> {
  const { reads, tree } = ports;
  const look = async () => {
    const [[page], [access]] = await Promise.all([
      reads.once("page", { id }),
      reads.once("access", { id }),
    ]);
    return { parentId: page?.document.parentId ?? null, of: access?.teamspaceId ?? null };
  };
  const was = await look();
  const next = nextBeside(tree.getSnapshot().items, id);
  const beside = next === null ? {} : { beforeId: next };
  return async () => {
    const now = await look();
    // Sync may not have brought the move yet: then it still stands where it was.
    const isThere = now.parentId === null && now.of === to;
    const isBack = now.parentId === was.parentId && now.of === was.of;
    if (!isThere && !isBack) throw new Error(CHANGED_SINCE);
    if (was.parentId === null) await moveToSection(ports, id, was.of, beside);
    else if (isThere) await movePage(ports, id, was.parentId, beside);
    else throw new Error("the move has not come back from the server yet");
  };
}

// Moves a page, and asks first when other people would see it. `onMoved` is called when it is done, not
// when it was called off or refused; `onBusy`, around the work and not while the question stands.
export function createMover(
  ports: PagePorts,
  send: (effect: Toast) => void,
  questions: Questions,
  undo: ReturnType<typeof createUndo>,
): (
  id: string,
  to: MoveTo,
  on?: { onMoved?: () => void; onBusy?: (busy: boolean) => void },
) => void {
  const fail = failed(send, "Could not move the page");
  return (id, to, { onMoved = () => {}, onBusy = () => {} } = {}) => {
    const { parentId, teamspaceId, ...beside } = to;
    const run = async () => {
      const was = (await ports.reads.once("page", { id }))[0]?.document.parentId;
      const key = `moved ${id}`;
      if (parentId === null && teamspaceId !== undefined && ports.sendToSection) {
        const back = await wayBack(ports, id, teamspaceId);
        await moveToSection(ports, id, teamspaceId, beside);
        const name =
          teamspaceId === null
            ? "Private"
            : ((await teamspaceName(moveReads(ports.reads), teamspaceId)) ?? "the teamspace");
        undo.offer(`Moved to ${name}`, back, key);
      } else {
        const step = undo.step();
        await movePage(ports, id, parentId, beside, step);
        // Put elsewhere among the same pages it is still in front of them.
        if (was !== undefined && was !== parentId)
          undo.offer(`Moved to ${await placeName(ports, parentId)}`, step, key);
      }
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
