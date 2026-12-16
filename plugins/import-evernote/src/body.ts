// A note's body (ENML) reshaped into the HTML the editor reads (`app.editor.fromHtml`): Evernote's
// one `div` per line becomes paragraphs, checkboxes and tasks task lists, code blocks `pre`,
// attachments embeds, highlights marks and links to other notes wiki links.
import { importFileRef, importLink } from "@lydie/plugin-api/import";

import type { EnexTask } from "./enex.ts";

export type BodyContext = {
  // The plan file for an attachment's MD5; null when the note does not have it.
  fileOf(hash: string): string | null;
  // The page a link to a note with this text leads to.
  pageOf(title: string, href: string): string | null;
  tasks: readonly EnexTask[];
  warn(message: string): void;
};

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta"]);
const INLINE =
  /^(A|ABBR|B|BIG|CITE|CODE|DEL|EM|FONT|I|INS|MARK|Q|S|SMALL|SPAN|STRIKE|STRONG|SUB|SUP|U)$/;
const BLOCK =
  /^(ADDRESS|BLOCKQUOTE|CENTER|DIV|DL|H[1-6]|HR|OL|P|PRE|TABLE|UL|EN-CRYPT|EN-TODO-LIST)$/;
const NOTE_LINK = /^evernote:\/\/|^https?:\/\/(www\.)?evernote\.com\/(shard|l)\//i;

const styleOf = (node: Element) => node.getAttribute("style") ?? "";
const blank = (node: Node) => node.nodeType === 3 && !(node.textContent ?? "").trim();
const isElement = (node: Node | null | undefined): node is Element => node?.nodeType === 1;

function el(doc: Document, tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function hoist(node: Element) {
  node.replaceWith(...node.childNodes);
}

// ENML is XML: `<en-media/>` closes itself, which HTML only lets its own void elements do.
function closeEmptyElements(enml: string): string {
  return enml.replace(/<([a-zA-Z][\w-]*)(\s[^<>]*?)?\/>/g, (whole, tag: string, attrs = "") =>
    VOID.has(tag.toLowerCase()) ? whole : `<${tag}${attrs}></${tag}>`,
  );
}

function taskList(
  doc: Document,
  items: { checked: boolean; content: (Node | string)[] }[],
): HTMLElement {
  const list = el(doc, "ul", { "data-type": "taskList" });
  for (const item of items) {
    const li = el(doc, "li", { "data-type": "taskItem", "data-checked": String(item.checked) });
    const p = el(doc, "p");
    p.append(...item.content);
    li.append(p);
    list.append(li);
  }
  return list;
}

// Evernote's tasks are kept beside the body, which only marks where each group is shown.
function tasks(body: Element, ctx: BodyContext) {
  const doc = body.ownerDocument;
  const left = new Set(ctx.tasks);
  const items = (list: EnexTask[]) =>
    list.map((task) => ({
      checked: task.done,
      content: [task.due ? `${task.title} (due ${task.due.slice(0, 10)})` : task.title],
    }));
  for (const group of body.querySelectorAll("div")) {
    const style = styleOf(group);
    if (!/--en-task-group\s*:\s*true/.test(style)) continue;
    const id = /--en-id\s*:\s*([\w-]+)/.exec(style)?.[1];
    const own = ctx.tasks.filter((task) => task.group === id);
    for (const task of own) left.delete(task);
    if (own.length) group.replaceWith(taskList(doc, items(own)));
    else group.remove();
  }
  if (left.size) body.append(taskList(doc, items([...left])));
}

// Evernote writes a nested list beside the item it belongs to, not inside it.
function nestLists(body: Element) {
  for (const list of body.querySelectorAll("ul > ul, ul > ol, ol > ul, ol > ol")) {
    const before = list.previousElementSibling;
    if (before?.tagName === "LI") before.append(list);
    else {
      const li = el(body.ownerDocument, "li");
      list.replaceWith(li);
      li.append(list);
    }
  }
  // Or in an item of its own, which would be an empty bullet above it.
  for (const li of body.querySelectorAll("li")) {
    const before = li.previousElementSibling;
    const inside = [...li.childNodes].filter((n) => !blank(n));
    if (before?.tagName !== "LI" || inside.length === 0) continue;
    if (!inside.every((n) => n.nodeName === "UL" || n.nodeName === "OL")) continue;
    before.append(...inside);
    li.remove();
  }
}

function checklists(body: Element) {
  for (const list of body.querySelectorAll("ul")) {
    if (!/--en-todo\s*:\s*true/.test(styleOf(list))) continue;
    list.setAttribute("data-type", "taskList");
    for (const li of list.children) {
      if (li.tagName !== "LI") continue;
      li.setAttribute("data-type", "taskItem");
      li.setAttribute("data-checked", String(/--en-checked\s*:\s*true/.test(styleOf(li))));
    }
  }
}

// `<en-todo/>` is a checkbox in the text, and what follows it up to the end of the line is its
// item. A run of them becomes one task list.
function todos(body: Element) {
  const doc = body.ownerDocument;
  for (const todo of body.querySelectorAll("en-todo")) {
    while (
      todo.parentElement &&
      todo.parentElement !== body &&
      INLINE.test(todo.parentElement.tagName) &&
      [...todo.parentElement.childNodes].find((n) => !blank(n)) === todo
    ) {
      const wrapper = todo.parentElement;
      wrapper.before(todo);
      if (!wrapper.hasChildNodes()) wrapper.remove();
    }
  }
  const containers = new Set<Element>();
  for (const todo of body.querySelectorAll("en-todo")) {
    if (todo.parentElement) containers.add(todo.parentElement);
  }
  for (const container of containers) {
    if (container.tagName === "LI") {
      const box = container.querySelector(":scope > en-todo")!;
      container.setAttribute("data-type", "taskItem");
      container.setAttribute("data-checked", String(box.getAttribute("checked") === "true"));
      container.parentElement?.setAttribute("data-type", "taskList");
      for (const other of container.querySelectorAll(":scope > en-todo")) other.remove();
      continue;
    }
    const out: Node[] = [];
    let items: { checked: boolean; content: Node[] }[] | null = null;
    let item: Node[] | null = null;
    let text: HTMLElement | null = null;
    const closeList = () => {
      if (items) out.push(el(doc, "en-todo-list"), taskList(doc, items));
      items = null;
      item = null;
    };
    for (const node of [...container.childNodes]) {
      if (isElement(node) && node.tagName === "EN-TODO") {
        text = null;
        item = [];
        (items ??= []).push({ checked: node.getAttribute("checked") === "true", content: item });
      } else if (node.nodeName === "BR") {
        if (item) item = null;
        else text?.append(node);
      } else if (isElement(node) && BLOCK.test(node.tagName)) {
        closeList();
        text = null;
        out.push(node);
      } else if (item) {
        item.push(node);
      } else if (!blank(node) || text) {
        closeList();
        if (!text) out.push((text = el(doc, "p")));
        text.append(node);
      }
    }
    closeList();
    if (container === body) body.replaceChildren(...out);
    else container.replaceWith(...out);
  }
  // Each line was a block of its own: the lists made of adjacent lines are one list.
  for (const marker of body.querySelectorAll("en-todo-list")) {
    const list = marker.nextElementSibling!;
    const before = marker.previousElementSibling;
    marker.remove();
    if (before?.hasAttribute("data-en-todos")) {
      before.append(...list.children);
      list.remove();
    } else list.setAttribute("data-en-todos", "");
  }
  for (const list of body.querySelectorAll("[data-en-todos]"))
    list.removeAttribute("data-en-todos");
}

function codeBlocks(body: Element) {
  const doc = body.ownerDocument;
  const blocks = [...body.querySelectorAll("div")].filter((div) =>
    /-en-codeblock\s*:\s*true/.test(styleOf(div)),
  );
  for (const block of blocks) {
    if (!block.isConnected) continue;
    const lines: string[] = [];
    let line: string | null = null;
    const flush = () => {
      if (line !== null) lines.push(line);
      line = null;
    };
    const walk = (node: Node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) line = (line ?? "") + (child.textContent ?? "");
        else if (child.nodeName === "BR") {
          lines.push(line ?? "");
          line = null;
        } else if (isElement(child) && !INLINE.test(child.tagName)) {
          flush();
          walk(child);
          flush();
        } else walk(child);
      }
    };
    walk(block);
    flush();
    const language = /--en-syntaxLanguage\s*:\s*([\w+#-]+)/i.exec(styleOf(block))?.[1];
    const code = el(doc, "code", language ? { class: `language-${language.toLowerCase()}` } : {});
    code.textContent = lines.join("\n").replace(/ /g, " ");
    const pre = el(doc, "pre");
    pre.append(code);
    block.replaceWith(pre);
  }
}

// Text Evernote encrypted stays as it is in the export: only Evernote can decrypt it.
function encrypted(body: Element, ctx: BodyContext) {
  const doc = body.ownerDocument;
  const all = [...body.querySelectorAll("en-crypt")];
  for (const crypt of all) {
    const hint = crypt.getAttribute("hint");
    const note = el(doc, "p");
    note.textContent = `Encrypted in Evernote${hint ? ` (hint: ${hint})` : ""}. Decrypt it there to read it.`;
    const code = el(doc, "code");
    code.textContent = (crypt.textContent ?? "").trim();
    const pre = el(doc, "pre");
    pre.append(code);
    crypt.replaceWith(note, pre);
    lift(note, body);
    lift(pre, body);
  }
  if (all.length) {
    ctx.warn("Has text encrypted in Evernote, which was imported still encrypted.");
  }
}

// Splits what `node` is inside of, until it is among blocks.
function lift(node: Element, body: Element) {
  for (;;) {
    const parent = node.parentElement;
    if (!parent || parent === body) return;
    if (
      parent.tagName !== "P" &&
      !INLINE.test(parent.tagName) &&
      !/^H[1-6]$/.test(parent.tagName)
    ) {
      return;
    }
    const after = parent.cloneNode(false) as Element;
    while (node.nextSibling) after.append(node.nextSibling);
    parent.after(node);
    if ([...after.childNodes].some((n) => !blank(n))) node.after(after);
    if (![...parent.childNodes].some((n) => !blank(n))) parent.remove();
  }
}

// One `div` per line: those with text are paragraphs, those that only hold blocks are nothing,
// and an empty line (`<div><br/></div>`) is the space between two paragraphs.
function paragraphs(body: Element) {
  const doc = body.ownerDocument;
  for (const div of [...body.querySelectorAll("div, center")].reverse()) {
    if (div.hasAttribute("data-type")) continue;
    const nodes = [...div.childNodes];
    if (nodes.every((n) => blank(n) || n.nodeName === "BR")) div.remove();
    else if (nodes.some((n) => isElement(n) && BLOCK.test(n.tagName))) hoist(div);
    else {
      const p = el(doc, "p");
      p.append(...nodes);
      div.replaceWith(p);
    }
  }
  // Text straight in the note, in a cell or beside blocks.
  for (const parent of [body, ...body.querySelectorAll("blockquote, li, td, th")]) {
    const nodes = [...parent.childNodes];
    const mixed = nodes.some((n) => isElement(n) && BLOCK.test(n.tagName));
    if (parent !== body && !mixed) continue;
    let p: HTMLElement | null = null;
    for (const node of nodes) {
      if (isElement(node) && (BLOCK.test(node.tagName) || node.hasAttribute("data-type"))) p = null;
      else if (p) p.append(node);
      else if (!blank(node)) {
        p = el(doc, "p");
        node.replaceWith(p);
        p.append(node);
      }
    }
  }
  for (const p of body.querySelectorAll("p")) {
    const parts: Node[][] = [[]];
    const nodes = [...p.childNodes];
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i]!.nodeName === "BR" && nodes[i + 1]?.nodeName === "BR") {
        parts.push([]);
        while (nodes[i + 1]?.nodeName === "BR") i++;
      } else parts.at(-1)!.push(nodes[i]!);
    }
    const kept = parts
      .map((part) => {
        while (part.length && (blank(part.at(-1)!) || part.at(-1)!.nodeName === "BR")) part.pop();
        return part;
      })
      .filter((part) => part.some((n) => !blank(n)));
    p.replaceWith(
      ...kept.map((part) => {
        const next = el(doc, "p");
        next.append(...part);
        return next;
      }),
    );
  }
}

function media(body: Element, ctx: BodyContext) {
  const doc = body.ownerDocument;
  let missing = 0;
  for (const node of body.querySelectorAll("en-media")) {
    const file = ctx.fileOf((node.getAttribute("hash") ?? "").toLowerCase());
    if (!file) {
      missing++;
      node.remove();
      continue;
    }
    const embed = el(doc, "div", { "data-type": "embed", "data-target": importFileRef(file) });
    node.replaceWith(embed);
    lift(embed, body);
  }
  if (missing) {
    ctx.warn(
      missing === 1
        ? "An attachment the note shows is not in the export."
        : `${missing} attachments the note shows are not in the export.`,
    );
  }
}

function marks(body: Element) {
  for (const span of body.querySelectorAll("span")) {
    if (!/-evernote-highlight\s*:\s*true|--en-highlight\s*:/.test(styleOf(span))) continue;
    const mark = el(body.ownerDocument, "mark");
    mark.append(...span.childNodes);
    span.replaceWith(mark);
  }
  for (const mark of body.querySelectorAll("mark mark")) hoist(mark);
}

function links(body: Element, ctx: BodyContext) {
  const doc = body.ownerDocument;
  for (const a of body.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") ?? "";
    if (!NOTE_LINK.test(href)) continue;
    const label = (a.textContent ?? "").replace(/\s+/g, " ").trim();
    const page = label ? ctx.pageOf(label, href) : null;
    if (!page) continue;
    const link = el(doc, "a", {
      "data-type": "wiki-link",
      "data-target": importLink(page),
      "data-alias": label,
    });
    link.textContent = label;
    a.replaceWith(link);
  }
}

// The body's HTML for `app.editor.fromHtml`.
export function prepareBody(enml: string, ctx: BodyContext): string {
  const doc = new DOMParser().parseFromString(
    `<html><body>${closeEmptyElements(enml.replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/gi, ""))}</body></html>`,
    "text/html",
  );
  const body = doc.querySelector("en-note") ?? doc.body;
  for (const node of body.querySelectorAll("style, script, link, meta")) node.remove();
  tasks(body, ctx);
  nestLists(body);
  checklists(body);
  codeBlocks(body);
  todos(body);
  marks(body);
  links(body, ctx);
  paragraphs(body);
  encrypted(body, ctx);
  media(body, ctx);
  for (const p of body.querySelectorAll("p")) {
    if (!p.firstElementChild && !(p.textContent ?? "").trim()) p.remove();
  }
  return body.innerHTML;
}
