import { editNatively } from "../src/index";
import type { Block, Intent, Point, SelectionRange, Session, Update } from "../src/index";

type Loose<T> = T extends unknown ? Omit<T, "rev" | "seq"> : never;

// What an adapter does, without a text view: it holds the blocks, changes text itself the
// way a native view would, and applies the engine's patches. It throws when a patch does not
// fit what it holds, which is what a real view would get wrong on screen.
export class ReferenceView {
  blocks: Block[];
  rev: number;
  selection: SelectionRange | null;
  last: Update | null = null;
  private stop: () => void;

  constructor(private session: Session) {
    const snapshot = session.snapshot();
    this.blocks = [...snapshot.blocks];
    this.rev = snapshot.rev;
    this.selection = snapshot.selection;
    this.stop = session.subscribe((update) => this.apply(update));
  }

  destroy() {
    this.stop();
  }

  send(intent: Loose<Intent>): Update {
    const update = this.session.dispatch({ ...intent, rev: this.rev } as Intent);
    this.apply(update);
    return update;
  }

  // Typing, autocorrect, deleting inside a line: the view changes its own text first.
  type(text: string, from?: Point, to?: Point, composing = false): Update {
    const start = from ?? this.selection!.head;
    const end = to ?? start;
    const index = this.index(start.block);
    this.blocks[index] = editNatively(this.blocks[index]!, start.offset, end.offset, text);
    return this.send({ type: "edit", from: start, to: end, text, applied: true, composing });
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

  private apply(update: Update) {
    this.last = update;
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

// A range past the end of the text is what a native view would crash on.
function fits(block: Block) {
  for (const decoration of block.decorations ?? []) {
    if (decoration.from < 0 || decoration.from > decoration.to || decoration.to > block.text.length)
      throw new Error(
        `view: decoration ${decoration.id} does not fit ${JSON.stringify(block.text)}`,
      );
  }
}
