import type { Document, Operations } from "@lydie/contract";

import type { Handlers } from "../runtime.ts";

// One capture appended to the inbox: a list item (after `time` when given), extra lines indented.
export function captureLine(text: string, time?: string): string {
  const lines = text.trim().split(/\r?\n/);
  const first = `- ${time ? `${time} ` : ""}${lines[0] ?? ""}`;
  return [first, ...lines.slice(1).map((line) => `  ${line}`)].join("\n");
}

// `body` with `line` appended after a blank line, or straight onto a list it ends with.
export function appendTo(body: string, line: string): string {
  if (!body.trim()) return `${line}\n`;
  const trimmed = body.replace(/\s+$/, "");
  const lastLine = trimmed.split("\n").at(-1) ?? "";
  const separator = /^\s*[-*+] /.test(lastLine) ? "\n" : "\n\n";
  return `${trimmed}${separator}${line}\n`;
}

// The properties a titled capture fills in, made when the inbox becomes a collection. Keys are the
// frontmatter keys; Link is the key connectors match pages by.
export const INBOX_PROPERTIES = [
  { name: "Link", type: "url", key: "Link" },
  {
    name: "Type",
    type: "select",
    key: "Type",
    config: {
      options: [
        { name: "article", color: "blue" },
        { name: "selection", color: "yellow" },
        { name: "bookmark", color: "gray" },
        { name: "recipe", color: "orange" },
      ],
    },
  },
  { name: "Site", type: "text", key: "Site" },
  { name: "Captured", type: "createdTime" },
] as const;

export const inboxHandlers: Handlers<Operations> = {
  // Composite: its steps (doc.create, doc.updateBody) are logged and replayed on their own, with
  // the ids minted here, so a hosted replay lands in the same pages.
  async "inbox.capture"(ctx, input) {
    const name = input.inbox.toLowerCase();
    const topLevel = await ctx.tx.docs.children(input.workspaceId, null, {
      includeDeleted: false,
    });
    let inbox = topLevel.find((doc) => doc.title.trim().toLowerCase() === name);
    inbox ??= (await ctx.exec("doc.create", {
      workspaceId: input.workspaceId,
      parentId: null,
      title: input.inbox,
    })) as Document;

    if (input.title) {
      // The inbox becomes a collection once. One that was a collection and was turned back into a
      // page (a database row with deletedAt) stays a page: that was someone's choice.
      if (ctx.tx.databases && !(await ctx.tx.databases.get(inbox.id))) {
        await ctx.exec("database.create", {
          workspaceId: input.workspaceId,
          documentId: inbox.id,
          viewType: "list",
        });
        await ctx.exec("database.changeSchema", {
          databaseId: inbox.id,
          add: INBOX_PROPERTIES.map((p) => ({ ...p })),
        });
      }
      const properties = {
        ...input.properties,
        ...(input.url ? { Link: input.url } : {}),
        ...(input.type ? { Type: input.type } : {}),
      };
      const page = (await ctx.exec("doc.create", {
        workspaceId: input.workspaceId,
        parentId: inbox.id,
        title: input.title,
        markdown: input.markdown.endsWith("\n") ? input.markdown : `${input.markdown}\n`,
        ...(Object.keys(properties).length ? { properties } : {}),
      })) as Document;
      return { inboxId: inbox.id, documentId: page.id, created: true };
    }

    const text = input.url ? `${input.markdown} ${input.url}` : input.markdown;
    const body = (await ctx.tx.bodies.get(inbox.id))?.markdown ?? "";
    await ctx.exec("doc.updateBody", {
      id: inbox.id,
      markdown: appendTo(body, captureLine(text, input.time)),
    });
    return { inboxId: inbox.id, documentId: inbox.id, created: false };
  },
};
