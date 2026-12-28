// What every clip's Markdown goes through, whatever built it.
import { CAPTURE_MARKDOWN_MAX } from "@lydie/contract";
import { parse, schema, serialize } from "@lydie/markdown";

type Node = ReturnType<typeof schema.node>;

// Room for copied images: `![[<file name>]]` can be longer than the address it replaces.
export const CLIP_MARKDOWN_MAX = CAPTURE_MARKDOWN_MAX - 2_000;

export function restNote(url: string): string {
  const italic = schema.mark("italic");
  const link = schema.mark("link", { href: url, title: null });
  const note = schema.node("paragraph", null, [
    schema.text("This is longer than a clip can hold: the rest is ", [italic]),
    schema.text("on the page", [italic, link]),
    schema.text(".", [italic]),
  ]);
  return serialize(schema.node("doc", null, [note])).trimEnd();
}

// Markdown that fits in a capture, cut between two blocks and ending with a note. The note is
// written from the Markdown on either side of the cut.
export function fitMarkdown(
  markdown: string,
  noteFor: (kept: string, rest: string) => string,
  max = CLIP_MARKDOWN_MAX,
): string {
  if (markdown.length <= max) return markdown;
  const { doc, body } = parse(markdown);
  const spans = body.children ?? [];
  const room = max - Math.max(noteFor("", markdown).length, 200) - 4;
  let count = 0;
  while (count < spans.length && spans[count]!.to <= room) count++;
  while (count > 0 && doc.child(count - 1).type.name === "heading") count--;
  const end = count ? spans[count - 1]!.to : 0;
  const parts = [markdown.slice(0, end)];
  // One huge block (a list, a table, a wall of text) is cut inside, or little would be left.
  if (end < room * 0.8 && count < spans.length) {
    const next = spans.findIndex((span, i) => i >= count && span.to > room);
    if (next >= 0) {
      const start = spans[next]!.from;
      parts[0] = markdown.slice(0, start).trimEnd();
      parts.push(startOf(doc.child(next), room - start));
    }
  }
  const kept = parts.filter(Boolean).join("\n\n");
  const note = noteFor(kept, markdown.slice(end));
  return `${kept ? `${kept}\n\n` : ""}${note}\n`;
}

// The start of a block, at most `max` characters of Markdown.
function startOf(block: Node, max: number): string {
  const write = (node: Node) => serialize(schema.node("doc", null, [node])).trimEnd();
  const size = block.content.size;
  let pos = Math.floor((size * Math.max(max, 0)) / write(block).length);
  while (pos > 0) {
    const text = write(block.cut(0, boundary(block, pos)));
    if (text.length <= max) return text;
    pos = Math.floor(pos * Math.min(0.95, max / text.length));
  }
  return "";
}

// The end of the last item, row or word before `pos`, when that is near.
function boundary(block: Node, pos: number): number {
  const at = block.resolve(pos);
  for (let depth = 1; depth <= at.depth; depth++) {
    if (at.before(depth) >= pos * 0.8) return at.before(depth);
  }
  const text = at.parent.textBetween(0, at.parentOffset, " ", " ");
  const space = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"));
  if (space >= text.length * 0.8) return pos - (text.length - space);
  return /[\ud800-\udbff]$/.test(text) ? pos - 1 : pos;
}
