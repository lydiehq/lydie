import { Fragment } from "prosemirror-model";
import type { Mark, Node as PMNode } from "prosemirror-model";

import { namesOf } from "../names";
import type { MarkRole, Names, NodeRole } from "../names";
import { writeOwn } from "./own";
import type { Tag } from "./own";

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (value: unknown) => escape(String(value)).replace(/"/g, "&quot;");

const MARKS: { [role in MarkRole]?: string } = {
  bold: "strong",
  italic: "em",
  strike: "s",
  code: "code",
  highlight: "mark",
  underline: "u",
};

function image({ attrs }: PMNode): string {
  const alt = attrs.alt ? ` alt="${attr(attrs.alt)}"` : "";
  const title = attrs.title ? ` title="${attr(attrs.title)}"` : "";
  return `<img src="${attr(attrs.src ?? "")}"${alt}${title}>`;
}

function wrapped({ tag, attrs, before, inside }: Tag, content: string): string {
  let head = tag;
  for (const name in attrs) head += ` ${name}="${attr(attrs[name])}"`;
  const held = inside === undefined ? content : `<div${inside && ` ${inside}=""`}>${content}</div>`;
  return `<${head}>${before}${held}</${tag}>`;
}

function cellAttrs(node: PMNode): string {
  let out = "";
  const colspan = Number(node.attrs.colspan ?? 1);
  const rowspan = Number(node.attrs.rowspan ?? 1);
  if (colspan > 1) out += ` colspan="${colspan}"`;
  if (rowspan > 1) out += ` rowspan="${rowspan}"`;
  const widths = node.attrs.colwidth as unknown;
  if (Array.isArray(widths) && widths.length) out += ` colwidth="${attr(widths.join(","))}"`;
  if (node.attrs.align) out += ` style="text-align: ${attr(node.attrs.align)}"`;
  return out;
}

class Writer {
  constructor(private names: Names) {}

  private tagOf(mark: Mark): string {
    const role = this.names.roleOf(mark.type.name) as MarkRole | undefined;
    if (role === "link") return "a";
    return (role && MARKS[role]) ?? "span";
  }

  inline(content: Fragment): string {
    let out = "";
    let active: readonly Mark[] = [];
    const closeFrom = (index: number) => {
      for (let at = active.length - 1; at >= index; at--) out += `</${this.tagOf(active[at]!)}>`;
      active = active.slice(0, index);
    };
    content.forEach((node) => {
      let keep = 0;
      while (
        keep < active.length &&
        keep < node.marks.length &&
        active[keep]!.eq(node.marks[keep]!)
      )
        keep++;
      closeFrom(keep);
      for (const mark of node.marks.slice(keep)) {
        const tag = this.tagOf(mark);
        out += tag === "a" ? `<a href="${attr(mark.attrs.href ?? "")}">` : `<${tag}>`;
      }
      active = node.marks;
      out += this.leaf(node);
    });
    closeFrom(0);
    return out;
  }

  private leaf(node: PMNode): string {
    if (node.isText) return escape(node.text!);
    if (this.names.is(node, "lineBreak")) return "<br>";
    if (this.names.is(node, "image")) return image(node);
    const own = writeOwn(node, this.names, escape);
    if (own) return wrapped(own, escape(own.text));
    return escape(node.type.spec.leafText?.(node) ?? node.textContent);
  }

  private children(node: PMNode): string {
    let out = "";
    node.forEach((child) => (out += this.block(child)));
    return out;
  }

  block(node: PMNode): string {
    if (node.isInline) return this.inline(Fragment.from(node));
    switch (this.names.roleOf(node.type.name) as NodeRole | undefined) {
      case "paragraph":
        return `<p>${this.inline(node.content)}</p>`;
      case "heading": {
        const level = Number(node.attrs.level ?? 1);
        return `<h${level}>${this.inline(node.content)}</h${level}>`;
      }
      case "bulletList":
        return `<ul>${this.children(node)}</ul>`;
      case "orderedList": {
        const start = Number(node.attrs.start ?? 1);
        return `<ol${start !== 1 ? ` start="${start}"` : ""}>${this.children(node)}</ol>`;
      }
      case "listItem":
        return `<li>${this.children(node)}</li>`;
      // GitHub's task list, with what TipTap knows one by.
      case "taskList":
        return `<ul class="contains-task-list" data-type="taskList">${this.children(node)}</ul>`;
      case "taskItem":
        return `<li class="task-list-item" data-type="taskItem" data-checked="${node.attrs.checked === true}"><input type="checkbox" disabled${node.attrs.checked ? " checked" : ""}>${this.children(node)}</li>`;
      case "quote":
        return `<blockquote>${this.children(node)}</blockquote>`;
      case "codeBlock": {
        const { language } = node.attrs;
        const name = language ? ` class="language-${attr(language)}"` : "";
        return `<pre><code${name}>${escape(node.textContent)}</code></pre>`;
      }
      case "rule":
        return "<hr>";
      case "image":
        return image(node);
      case "table":
        return `<table><tbody>${this.children(node)}</tbody></table>`;
      case "tableRow":
        return `<tr>${this.children(node)}</tr>`;
      case "tableHeader":
        return `<th${cellAttrs(node)}>${this.children(node)}</th>`;
      case "tableCell":
        return `<td${cellAttrs(node)}>${this.children(node)}</td>`;
    }
    const own = writeOwn(node, this.names, escape);
    if (own)
      return wrapped(own, node.isTextblock || node.isLeaf ? escape(own.text) : this.children(node));
    if (node.isTextblock) return `<p>${this.inline(node.content)}</p>`;
    if (node.isLeaf) return `<p>${this.leaf(node)}</p>`;
    return `<div>${this.children(node)}</div>`;
  }
}

// HTML for other apps to paste: the same tags `readHTML` reads, other blocks as what they hold.
export function writeHTML(content: Fragment, names?: Names): string {
  const first = content.firstChild;
  if (!first) return "";
  const writer = new Writer(names ?? namesOf(first.type.schema));
  let out = "";
  let inlineRun = "";
  content.forEach((node) => {
    if (node.isInline) {
      inlineRun += writer.inline(Fragment.from(node));
      return;
    }
    out += inlineRun + writer.block(node);
    inlineRun = "";
  });
  return out + inlineRun;
}
