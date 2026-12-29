import type { Node as PMNode } from "prosemirror-model";

import type { Definitions } from "./define";
import { OBJECT } from "./types";

// Text as a reader sees it, with where each character starts and ends in the document. An inline
// object counts as what its pill says, as a whole; one that says nothing separates words, or is
// left out with `objects` false.
export class ReadText {
  text = "";
  readonly starts: number[] = [];
  readonly ends: number[] = [];

  constructor(
    private definitions: Definitions,
    private objects: boolean,
  ) {}

  block(block: PMNode, blockPos: number) {
    let pos = blockPos + 1;
    for (const child of block.content.content) {
      if (child.isText) {
        const value = child.text!;
        this.text += value;
        for (let at = 0; at < value.length; at++) {
          this.starts.push(pos + at);
          this.ends.push(pos + at + 1);
        }
      } else this.add(this.said(child), pos, pos + child.nodeSize);
      pos += child.nodeSize;
    }
  }

  // The text `block` would add.
  textOf(block: PMNode): string {
    let text = "";
    for (const child of block.content.content)
      text += child.isText ? child.text! : this.said(child);
    return text;
  }

  add(value: string, from: number, to: number) {
    this.text += value;
    for (let at = 0; at < value.length; at++) {
      this.starts.push(from);
      this.ends.push(to);
    }
  }

  private said(node: PMNode): string {
    const definition = this.definitions.blocks[node.type.name];
    const view = definition?.tier === "atom" ? definition.view?.(node) : undefined;
    if (view?.kind === "pill") return view.text;
    return node.textContent || (this.objects ? OBJECT : "");
  }
}
