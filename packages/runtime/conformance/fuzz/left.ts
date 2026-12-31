// The rule itself, told from what people see and not from what the runtime notes: a value an undo replaces is
// the one the change it undoes had left there, whoever wrote it.
import { plain } from "../../src/places.ts";
import type { Row, State } from "../recording.ts";

type Cells = ReadonlyMap<string, unknown>;
// What one action wrote. Everything it journaled is undone together.
type Change = Map<string, { was: unknown; left: unknown }>;

const isSame = (a: unknown, b: unknown) =>
  JSON.stringify(plain(a)) === JSON.stringify(plain(b)) || (a ?? null) === (b ?? null);

const undone = (state: Required<State>) =>
  new Set((state.history as Row[]).filter((row) => row.undoneAt).map((row) => String(row.id)));

// The newest change of which the undo would write there.
const writerOf = (cell: string, state: Required<State>, known: ReadonlyMap<string, Change>) => {
  const [id, field] = cell.split(" ");
  return (state.history as Row[]).findLast(
    (row) =>
      !row.undoneAt &&
      known.has(String(row.id)) &&
      ((row.inverse ?? []) as { input: Row }[]).some(
        ({ input }) => input.id === id && Object.hasOwn(input, field!),
      ),
  );
};

export function createLeft() {
  const changes = new Map<string, Change>();
  return {
    // After an action. For an undo: the first value it replaced that its change had not left.
    note(
      action: { isUndo: boolean; isTidying: boolean; madeRoom: ReadonlySet<string> },
      [before, now]: readonly [Required<State>, Cells],
      [after, then]: readonly [Required<State>, Cells],
      mayReplace: (cell: string, value: unknown) => boolean,
    ): string | null {
      const written: Change = new Map();
      for (const cell of new Set([...now.keys(), ...then.keys()])) {
        const [was, left] = [now.get(cell), then.get(cell)];
        if (!isSame(was, left)) written.set(cell, { was, left });
      }
      // The host put in order what was just written, or a sibling got another key to make room: that is
      // what the change left now.
      const settle = (cells: Iterable<[string, { was: unknown; left: unknown }]>) => {
        for (const [cell, { was, left }] of cells) {
          // A title given away and back in one change is told by what the folder made of it.
          const writer = changes.get(String(writerOf(cell, before, changes)?.id));
          if (writer && !writer.has(cell)) writer.set(cell, { was, left });
          for (const change of changes.values()) {
            const known = change.get(cell);
            if (known && isSame(known.left, was)) known.left = left;
            if (known && isSame(known.was, was)) known.was = left;
          }
        }
      };
      if (action.isTidying) {
        settle(written);
        return null;
      }
      const room = [...written].filter(([cell]) => action.madeRoom.has(cell));
      settle(room);
      for (const [cell] of room) written.delete(cell);
      let wrong: string | null = null;
      if (action.isUndo) {
        const already = undone(before);
        const ids = [...undone(after)]
          .filter((id) => !already.has(id))
          .sort()
          .reverse();
        const back = [...new Set(ids.flatMap((id) => changes.get(id) ?? []))];
        for (const [cell, { was }] of written) {
          const known = back.flatMap((change) => change.get(cell) ?? []);
          const found = [was, ...known.map((change) => change.was)];
          const at = known.findIndex(({ left }, i) => !isSame(left, found[i]));
          if ((known.length > 0 && at < 0) || mayReplace(cell, was)) continue;
          const left = known.length === 0 ? "nothing" : JSON.stringify(known[at]!.left);
          wrong ??= `${cell.replace(/^\S+ /, "")}: replaced ${JSON.stringify(found[Math.max(at, 0)])}, and had left ${left}`;
        }
      }
      const old = new Set((before.history as Row[]).map((row) => String(row.id)));
      for (const { id } of after.history as Row[])
        if (!old.has(String(id))) changes.set(String(id), written);
      return wrong;
    },
  };
}
