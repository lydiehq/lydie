import { type CaptureType, type Color, type Document, isUuid, LydieError } from "@lydie/contract";
import type { Operations } from "@lydie/contract";

import type { Handlers, MutationContext } from "../runtime.ts";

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

const TYPE_COLORS: Record<CaptureType, Color> = {
  article: "blue",
  selection: "yellow",
  bookmark: "gray",
  recipe: "orange",
  video: "red",
  post: "pink",
};

// The properties a titled capture fills in, made when the inbox becomes a collection. Keys are the
// frontmatter keys; Link is the key connectors match pages by.
export const INBOX_PROPERTIES = [
  { name: "Link", type: "url", key: "Link" },
  {
    name: "Type",
    type: "select",
    key: "Type",
    config: {
      options: Object.entries(TYPE_COLORS).map(([name, color]) => ({ name, color })),
    },
  },
  { name: "Site", type: "text", key: "Site" },
  { name: "Captured", type: "createdTime" },
] as const;

// An inbox made before a capture type existed lacks its option, and doc.create does not add
// options (database.setValues would), so the value would show as an uncoloured stray. Kept when the
// capture is undone: addOption's inverse restores the whole config, dropping options added since.
async function ensureTypeOption(ctx: MutationContext, inboxId: string, type: CaptureType) {
  const property = (await ctx.tx.databases?.properties(inboxId))?.find(
    (p) => p.key === "Type" && p.type === "select",
  );
  if (!property || property.config.options?.some((o) => o.name === type)) return;
  await ctx.exec(
    "database.addOption",
    { propertyId: property.id, option: { name: type, color: TYPE_COLORS[type] } },
    { keep: true },
  );
}

const beyondInbox = (message: string) =>
  new LydieError("forbidden", message, { hint: "Ask for a token with docs:write." });

// A value of a two-way relation is also written on the page it names.
async function refuseBackLinks(
  ctx: MutationContext,
  inboxId: string,
  properties: Record<string, unknown>,
) {
  const linking = Object.keys(properties).filter((key) => [properties[key]].flat().some(isUuid));
  if (linking.length === 0) return;
  const relation = (await ctx.tx.databases?.properties(inboxId))?.find(
    (p) => p.type === "relation" && p.config.relation?.twoWay && linking.includes(p.key),
  );
  if (relation) {
    throw beyondInbox(`"${relation.name}" links other pages back, which requires docs:write`);
  }
}

export const inboxHandlers: Handlers<Operations> = {
  // Composite: its steps (doc.create, doc.updateBody) are logged and replayed on their own, with
  // the ids minted here, so a hosted replay lands in the same pages.
  async "inbox.capture"(ctx, input) {
    const name = input.inbox.toLowerCase();
    // inbox:write alone reaches the inbox and nothing else.
    const narrow = ctx.may?.("docs:write") === false;
    if (narrow && name !== "inbox") {
      throw beyondInbox("Adding to another page than the inbox requires docs:write");
    }
    const topLevel = await ctx.tx.docs.children(input.workspaceId, null, {
      includeDeleted: false,
    });
    const named = topLevel.filter((doc) => doc.title.trim().toLowerCase() === name);
    // Someone else's may come first, shared to read only.
    const editable =
      named.length > 1 ? await ctx.tx.docs.editable?.(named.map((doc) => doc.id)) : undefined;
    let inbox = named.find((doc) => editable?.has(doc.id)) ?? named[0];
    inbox ??= (await ctx.exec("doc.create", {
      workspaceId: input.workspaceId,
      parentId: null,
      title: input.inbox,
    })) as Document;

    if (input.title) {
      // The inbox becomes a collection once. One that was a collection and was turned back into a
      // page (a database row with deletedAt) stays a page: that was someone's choice.
      const database = await ctx.tx.databases?.get(inbox.id);
      if (ctx.tx.databases && !database) {
        await ctx.exec("database.create", {
          workspaceId: input.workspaceId,
          documentId: inbox.id,
          viewType: "list",
        });
        await ctx.exec("database.changeSchema", {
          databaseId: inbox.id,
          add: INBOX_PROPERTIES.map((p) => ({ ...p })),
        });
      } else if (database && !database.deletedAt && input.type) {
        await ensureTypeOption(ctx, inbox.id, input.type);
      }
      const properties = {
        ...input.properties,
        ...(input.url ? { Link: input.url } : {}),
        ...(input.type ? { Type: input.type } : {}),
      };
      if (narrow) await refuseBackLinks(ctx, inbox.id, properties);
      const page = (await ctx.exec("doc.create", {
        workspaceId: input.workspaceId,
        parentId: inbox.id,
        title: input.title,
        markdown: input.markdown.endsWith("\n") ? input.markdown : `${input.markdown}\n`,
        ...(Object.keys(properties).length ? { properties } : {}),
      })) as Document;
      for (const file of input.attachments ?? []) {
        await ctx.exec("attachment.create", {
          workspaceId: input.workspaceId,
          documentId: page.id,
          ...file,
        });
      }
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
