import { Fragment } from "prosemirror-model";
import type { Mark, Node as PMNode } from "prosemirror-model";

import { wikiLinkLabel, wikiLinkSource } from "../lydie/rules";
import type { WikiLinkAttrs } from "../lydie/rules";
import { writeOwn } from "./lydie";
import type { Tag } from "./lydie";

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const attr = (value: unknown) => escape(String(value)).replace(/"/g, "&quot;");

const MARKS: Record<string, string> = {
  bold: "strong",
  italic: "em",
  strike: "s",
  code: "code",
  highlight: "mark",
  underline: "u",
};

function open(mark: Mark): string {
  if (mark.type.name === "link") return `<a href="${attr(mark.attrs.href ?? "")}">`;
  return `<${MARKS[mark.type.name] ?? "span"}>`;
}

function close(mark: Mark): string {
  if (mark.type.name === "link") return "</a>";
  return `</${MARKS[mark.type.name] ?? "span"}>`;
}

function inline(content: Fragment): string {
  let out = "";
  let active: readonly Mark[] = [];
  const closeFrom = (index: number) => {
    for (let at = active.length - 1; at >= index; at--) out += close(active[at]!);
    active = active.slice(0, index);
  };
  content.forEach((node) => {
    let keep = 0;
    while (keep < active.length && keep < node.marks.length && active[keep]!.eq(node.marks[keep]!))
      keep++;
    closeFrom(keep);
    for (const mark of node.marks.slice(keep)) out += open(mark);
    active = node.marks;
    out += leaf(node);
  });
  closeFrom(0);
  return out;
}

function leaf(node: PMNode): string {
  if (node.isText) return escape(node.text!);
  switch (node.type.name) {
    case "hardBreak":
      return "<br>";
    case "image":
      return `<img src="${attr(node.attrs.src ?? "")}"${node.attrs.alt ? ` alt="${attr(node.attrs.alt)}"` : ""}${node.attrs.title ? ` title="${attr(node.attrs.title)}"` : ""}>`;
  }
  const own = writeOwn(node, escape);
  if (own) return wrapped(own, escape(said(node)));
  return escape(node.type.spec.leafText?.(node) ?? node.textContent);
}

// What another app shows of one of Lydie's own nodes.
function said(node: PMNode): string {
  const { attrs } = node;
  switch (node.type.name) {
    case "wikiLink":
      return wikiLinkLabel(attrs as WikiLinkAttrs);
    case "embed":
      return `![[${wikiLinkSource(attrs as WikiLinkAttrs)}]]`;
    case "footnoteReference":
      return String(attrs.label);
    case "rawBlock":
    case "rawInline":
      return String(attrs.source);
  }
  return node.textContent;
}

function wrapped({ tag, attrs, before = "", inside }: Tag, content: string): string {
  let head = tag;
  for (const name in attrs) head += ` ${name}="${attr(attrs[name])}"`;
  const held = inside === undefined ? content : `<div${inside && ` ${inside}=""`}>${content}</div>`;
  return `<${head}>${before}${held}</${tag}>`;
}

const children = (node: PMNode) => {
  let out = "";
  node.forEach((child) => (out += block(child)));
  return out;
};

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

function block(node: PMNode): string {
  if (node.isInline) return inline(Fragment.from(node));
  switch (node.type.name) {
    case "paragraph":
      return `<p>${inline(node.content)}</p>`;
    case "heading":
      return `<h${Number(node.attrs.level ?? 1)}>${inline(node.content)}</h${Number(node.attrs.level ?? 1)}>`;
    case "bulletList":
      return `<ul>${children(node)}</ul>`;
    case "orderedList": {
      const start = Number(node.attrs.start ?? 1);
      return `<ol${start !== 1 ? ` start="${start}"` : ""}>${children(node)}</ol>`;
    }
    case "listItem":
      return `<li>${children(node)}</li>`;
    // GitHub's task list, with what the web editor (TipTap) knows one by.
    case "taskList":
      return `<ul class="contains-task-list" data-type="taskList">${children(node)}</ul>`;
    case "taskItem":
      return `<li class="task-list-item" data-type="taskItem" data-checked="${node.attrs.checked === true}"><input type="checkbox" disabled${node.attrs.checked ? " checked" : ""}>${children(node)}</li>`;
    case "blockquote":
      return `<blockquote>${children(node)}</blockquote>`;
    case "codeBlock": {
      const language = node.attrs.language ? ` class="language-${attr(node.attrs.language)}"` : "";
      return `<pre><code${language}>${escape(node.textContent)}</code></pre>`;
    }
    case "horizontalRule":
      return "<hr>";
    case "image":
      return leaf(node);
    case "table":
      return `<table><tbody>${children(node)}</tbody></table>`;
    case "tableRow":
      return `<tr>${children(node)}</tr>`;
    case "tableHeader":
      return `<th${cellAttrs(node)}>${children(node)}</th>`;
    case "tableCell":
      return `<td${cellAttrs(node)}>${children(node)}</td>`;
  }
  const own = writeOwn(node, escape);
  if (own) {
    const text = node.isTextblock || node.isLeaf;
    return wrapped(own, text ? escape(said(node)) : children(node));
  }
  if (node.isTextblock) return `<p>${inline(node.content)}</p>`;
  if (node.isLeaf) return `<p>${leaf(node)}</p>`;
  return `<div>${children(node)}</div>`;
}

// HTML for other apps to paste: the same tags `readHTML` reads, other blocks as what they hold.
export function writeHTML(content: Fragment): string {
  let out = "";
  let inlineRun = "";
  content.forEach((node) => {
    if (node.isInline) {
      inlineRun += inline(Fragment.from(node));
      return;
    }
    out += inlineRun + block(node);
    inlineRun = "";
  });
  return out + inlineRun;
}
