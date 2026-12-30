// Documents for tests, written short: the Markdown of StarterKit's blocks and marks and of tables.
// Not a Markdown parser: only what the tests write.
import type { Mark, Node as PMNode, Schema } from "prosemirror-model";

import { testSchema } from "./schema";

const MARKS: [RegExp, string][] = [
  [/^\*\*(.+?)\*\*/, "bold"],
  [/^\*(.+?)\*/, "italic"],
  [/^~~(.+?)~~/, "strike"],
  [/^==(.+?)==/, "highlight"],
];

function inline(schema: Schema, text: string, marks: readonly Mark[] = []): PMNode[] {
  const out: PMNode[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push(schema.text(plain, marks));
    plain = "";
  };
  const within = (name: string, attrs?: Record<string, unknown>) =>
    schema.marks[name]!.create(attrs).addToSet(marks);
  for (let at = 0; at < text.length;) {
    const rest = text.slice(at);
    const code = /^`([^`]+)`/.exec(rest);
    const image = /^!\[([^\]]*)\]\(([^)]*)\)/.exec(rest);
    const link = /^\[([^\]]+)\]\(([^)]*)\)/.exec(rest);
    const mark = MARKS.map(([pattern, name]) => ({ found: pattern.exec(rest), name })).find(
      ({ found }) => found,
    );
    if (rest.startsWith("\\") && rest.length > 1) {
      plain += rest[1]!;
      at += 2;
      continue;
    }
    const found = code ?? image ?? link ?? mark?.found;
    if (!found) {
      plain += rest[0]!;
      at++;
      continue;
    }
    flush();
    if (code) out.push(schema.text(code[1]!, within("code")));
    else if (image) out.push(schema.nodes.image!.create({ src: image[2], alt: image[1] || null }));
    else if (link) out.push(...inline(schema, link[1]!, within("link", { href: link[2] })));
    else out.push(...inline(schema, found[1]!, within(mark!.name)));
    at += found[0].length;
  }
  flush();
  return out;
}

const BULLET = /^([-*+])(?: (?:\[([ x])\](?: |$))?|$)/;
const NUMBER = /^(\d+)\. /;
const ALIGN = /^:?-+:?$/;
const cellsOf = (line: string) => line.slice(1, -1).split("|");

function blocks(schema: Schema, lines: readonly string[]): PMNode[] {
  const n = schema.nodes;
  const out: PMNode[] = [];
  let at = 0;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length)
      out.push(n.paragraph!.create(null, inline(schema, paragraph.join("\n").trimEnd())));
    paragraph = [];
  };
  while (at < lines.length) {
    const line = lines[at]!;
    const fence = /^```(\S*)/.exec(line);
    const heading = /^(#{1,6}) (.*)/.exec(line);
    if (!line.trim()) {
      flush();
      at++;
    } else if (fence) {
      flush();
      const end = lines.indexOf("```", at + 1);
      if (end < 0) throw new Error("a fence that does not end");
      const text = lines.slice(at + 1, end).join("\n");
      out.push(
        n.codeBlock!.create({ language: fence[1] || null }, text ? schema.text(text) : null),
      );
      at = end + 1;
    } else if (heading) {
      flush();
      const level = heading[1]!.length;
      out.push(n.heading!.create({ level }, inline(schema, heading[2]!)));
      at++;
    } else if (line === "---") {
      flush();
      out.push(n.horizontalRule!.create());
      at++;
    } else if (line.startsWith(">")) {
      flush();
      const held: string[] = [];
      for (; lines[at]?.startsWith(">"); at++) held.push(lines[at]!.replace(/^> ?/, ""));
      out.push(n.blockquote!.create(null, blocks(schema, held)));
    } else if (line.startsWith("|")) {
      flush();
      const rows: string[] = [];
      for (; lines[at]?.startsWith("|"); at++) rows.push(lines[at]!);
      const aligned = cellsOf(rows[1]!).map((each) => {
        const mark = each.trim();
        if (!ALIGN.test(mark)) throw new Error(`not a table: ${rows[1]}`);
        if (mark.startsWith(":")) return mark.endsWith(":") ? "center" : "left";
        return mark.endsWith(":") ? "right" : null;
      });
      rows.splice(1, 1);
      const made = rows.map((row, index) =>
        n.tableRow!.create(
          null,
          cellsOf(row).map((cell, column) =>
            (index ? n.tableCell! : n.tableHeader!).create(
              { align: aligned[column] ?? null },
              n.paragraph!.create(null, inline(schema, cell.trim())),
            ),
          ),
        ),
      );
      out.push(n.table!.create(null, made));
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      flush();
      const number = NUMBER.exec(line);
      const task = BULLET.exec(line)?.[2] !== undefined;
      const kind = number ? NUMBER : BULLET;
      const items: PMNode[] = [];
      while (at < lines.length && kind.test(lines[at]!)) {
        const found = kind.exec(lines[at]!)!;
        if (!number && (found[2] !== undefined) !== task) break;
        const width = number ? found[0].length : 2;
        const held = [lines[at]!.slice(found[0].length)];
        for (at++; at < lines.length; at++) {
          const next = lines[at]!;
          if (next.trim() && !next.startsWith(" ".repeat(width))) break;
          held.push(next.slice(width));
        }
        const content = blocks(schema, held);
        if (content[0]?.type !== n.paragraph) content.unshift(n.paragraph!.create());
        items.push(
          task
            ? n.taskItem!.create({ checked: found[2] === "x" }, content)
            : n.listItem!.create(null, content),
        );
      }
      const start = number ? { start: Number(number[1]) } : null;
      const list = number ? n.orderedList! : task ? n.taskList! : n.bulletList!;
      out.push(list.create(start, items));
    } else {
      paragraph.push(line);
      at++;
    }
  }
  flush();
  return out;
}

export function parse(markdown: string, schema: Schema = testSchema): { doc: PMNode } {
  const content = blocks(schema, markdown.split("\n"));
  const doc = schema.nodes.doc!.create(
    null,
    content.length ? content : schema.nodes.paragraph!.create(),
  );
  doc.check();
  return { doc };
}
