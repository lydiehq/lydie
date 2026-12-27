import { editNatively } from "../src/index";
import type {
  Block,
  Intent,
  MarkValue,
  Point,
  Request,
  SelectionRange,
  Session,
  Update,
} from "../src/index";
import { marksAt } from "../src/patch";

type Loose<T> = T extends unknown ? Omit<T, "rev" | "seq"> : never;

// What an adapter does, without a text view: it holds the blocks, changes text itself the
// way a native view would, and applies the engine's patches. It throws when a patch does not
// fit what it holds, which is what a real view would get wrong on screen.
export class ReferenceView {
  blocks: Block[];
  rev: number;
  selection: SelectionRange | null;
  last: Update | null = null;
  // Every request the engine made, as a host would act on them.
  requests: Request[] = [];
  // The input rule the last update ended with: a Backspace now takes it back.
  ruled: string | null = null;
  // The last blocks have not come yet.
  partial: boolean;
  private stop: () => void;
  // Where the view just deleted text itself, and the marks text typed there gets.
  private carried: { at: Point; marks: readonly MarkValue[] } | null = null;

  // `snapshot`: what the session was opened with, when that was only its first blocks.
  constructor(
    private session: Session,
    snapshot = session.snapshot(),
  ) {
    this.partial = snapshot.more === true;
    this.blocks = [...snapshot.blocks];
    this.rev = snapshot.rev;
    this.selection = snapshot.selection;
    this.stop = session.subscribe((update) => this.apply(update));
  }

  destroy() {
    this.stop();
  }

  send(intent: Loose<Intent>): Update {
    const carried = this.carried;
    this.carried = null;
    const head = this.selection?.head;
    const stays =
      intent.type === "select" &&
      head !== undefined &&
      samePoint(intent.anchor, head) &&
      samePoint(intent.head, head);
    if (stays) this.carried = carried;
    const update = this.session.dispatch({ ...intent, rev: this.rev } as Intent);
    this.apply(update);
    return update;
  }

  // Typing, autocorrect, deleting inside a line: the view changes its own text first.
  // `selection` is where its caret is then, when that is not the end of the text.
  type(
    text: string,
    from?: Point,
    to?: Point,
    composing = false,
    selection?: SelectionRange,
  ): Update {
    const start = from ?? this.selection!.head;
    const end = to ?? start;
    const index = this.index(start.block);
    const block = this.blocks[index]!;
    const carried = this.carried;
    const marks =
      carried && samePoint(carried.at, start) && samePoint(start, end) ? carried.marks : undefined;
    this.blocks[index] = editNatively(block, start.offset, end.offset, text, marks);
    const deleted =
      !text && end.offset > start.offset
        ? { at: start, marks: marksAt(block, start.offset) }
        : null;
    const update = this.send({
      type: "edit",
      from: start,
      to: end,
      text,
      applied: true,
      composing,
      ...(selection ? { selection } : {}),
    });
    this.carried = deleted;
    return update;
  }

  text(): string {
    return this.blocks.map((block) => block.text).join("\n");
  }

  block(key: string): Block {
    return this.blocks[this.index(key)]!;
  }

  private index(key: string): number {
    const index = this.blocks.findIndex((block) => block.key === key);
    if (index < 0) throw new Error(`view: no block ${key}`);
    return index;
  }

  apply(update: Update) {
    this.last = update;
    this.partial = update.more === true;
    this.ruled = update.ruled;
    this.requests.push(...update.requests);
    this.rev = update.rev;
    this.selection = update.selection;
    if (update.reset) {
      this.blocks = [...update.reset];
      for (const block of this.blocks) fits(block);
      return;
    }
    for (const patch of update.patches) {
      if (patch.type === "splice") {
        for (const key of patch.remove) this.blocks.splice(this.index(key), 1);
        const at = patch.after === null ? 0 : this.index(patch.after) + 1;
        for (const block of patch.insert) fits(block);
        this.blocks.splice(at, 0, ...patch.insert);
        continue;
      }
      const index = this.index(patch.block.key);
      const held = this.blocks[index]!;
      if (!patch.whole) {
        const text = patch.text
          ? held.text.slice(0, patch.text.from) + patch.text.insert + held.text.slice(patch.text.to)
          : held.text;
        if (text !== patch.block.text) {
          throw new Error(
            `view: patch leaves ${JSON.stringify(text)}, engine has ${JSON.stringify(patch.block.text)}`,
          );
        }
      }
      fits(patch.block);
      this.blocks[index] = patch.block;
    }
  }
}

const samePoint = (a: Point, b: Point) => a.block === b.block && a.offset === b.offset;

// A range past the end of the text is what a native view would crash on.
function fits(block: Block) {
  for (const decoration of block.decorations ?? []) {
    if (decoration.from < 0 || decoration.from > decoration.to || decoration.to > block.text.length)
      throw new Error(
        `view: decoration ${decoration.id} does not fit ${JSON.stringify(block.text)}`,
      );
  }
}
