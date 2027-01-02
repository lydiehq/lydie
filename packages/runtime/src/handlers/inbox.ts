import { checkValue, clipProperty, findOption, isUuid, LydieError } from "@lydie/contract";
import type {
  CaptureType,
  ClipRule,
  Color,
  Database,
  DatabaseProperty,
  Document,
  Operations,
  Properties,
  PropertyValue,
} from "@lydie/contract";

import type { Handlers, MutationContext, QueryContext } from "../runtime.ts";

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
  if (!property || findOption(property.config.options ?? [], type)) return;
  await ctx.exec(
    "database.addOption",
    { propertyId: property.id, option: { name: type, color: TYPE_COLORS[type] } },
    { keep: true },
  );
}

// Whether all the caller may do is add to the inbox (inbox:write without docs:write).
const isNarrow = (ctx: QueryContext) => ctx.may?.("docs:write") === false;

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

// The answer to a capture that was made before, whose answer the caller did not get. Also when the page is in
// the trash or somewhere else by now: whoever put it there had it.
async function madeBefore(
  ctx: MutationContext,
  input: { workspaceId: string; id?: string | undefined; inbox: string },
) {
  const page = input.id ? await ctx.tx.docs.get(input.id) : null;
  if (!page) return null;
  const home = page.parentId ? await ctx.tx.docs.get(page.parentId) : null;
  const isInbox =
    home?.parentId === null && home.title.trim().toLowerCase() === input.inbox.toLowerCase();
  const isHome =
    home !== null &&
    (isInbox || (await takers(ctx, input.workspaceId)).some((t) => t.doc.id === home.id));
  // inbox:write alone may not learn of other pages.
  if (page.workspaceId !== input.workspaceId || !home || (isNarrow(ctx) && !isHome)) {
    throw new LydieError("conflict", `Document ${page.id} already exists`);
  }
  return {
    inboxId: home.id,
    documentId: page.id,
    created: true,
    destination: { id: home.id, title: home.title },
  };
}

type Taker = { database: Database; doc: Document; rule: ClipRule };

// The collections that take a type of clip, the oldest first: the one a clip of that type goes
// to. Two can take the same type when it was set on two devices before they synced. Only those the
// caller may edit. Setting one to take clips is what lets inbox:write alone add to it: the caller
// cannot name one.
async function takers(ctx: QueryContext, workspaceId: string): Promise<Taker[]> {
  const { tx } = ctx;
  const out: Taker[] = [];
  const all = (await tx.databases?.list(workspaceId)) ?? [];
  const taking = all.filter((d) => !d.deletedAt && d.config.clips?.length);
  if (taking.length === 0) return out;
  const editable = await tx.docs.editable?.(taking.map((d) => d.id));
  const databases = taking.filter((d) => !editable || editable.has(d.id));
  databases.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const database of databases) {
    const doc = await tx.docs.get(database.id);
    if (!doc || doc.deletedAt) continue;
    for (const rule of database.config.clips ?? []) {
      if (!out.some((taker) => taker.rule.type === rule.type)) out.push({ database, doc, rule });
    }
  }
  return out;
}

// Where each field of a clip goes in a collection: `values` by property id, for the properties
// that take them, and `own` for what stays on the page under its own name.
export function placeFields(
  fields: Properties,
  rule: ClipRule,
  properties: readonly DatabaseProperty[],
): { values: Record<string, PropertyValue>; own: Properties } {
  const values: Record<string, PropertyValue> = {};
  const own: Properties = {};
  for (const [key, value] of Object.entries(fields)) {
    const property = clipProperty(key, rule, properties);
    if (property === null) continue;
    const checked = property ? checkValue(property, value) : null;
    if (property && checked?.ok) values[property.id] = checked.value;
    // The clip's type is the collection: only a property that asks for it gets it.
    else if (key !== "Type") own[key] = value;
  }
  return { values, own };
}

export const inboxHandlers: Handlers<Operations> = {
  async "inbox.destinations"(ctx, input) {
    const found = await takers(ctx, input.workspaceId);
    return {
      destinations: found.map(({ rule, doc }) => ({
        type: rule.type,
        id: doc.id,
        title: doc.title,
      })),
    };
  },

  // Composite: its steps (doc.create, doc.updateBody) are logged and replayed on their own, with
  // the ids minted here, so a hosted replay lands in the same pages.
  async "inbox.capture"(ctx, input) {
    const name = input.inbox.toLowerCase();
    // inbox:write alone reaches the inbox, and the collections set to take clips.
    const narrow = isNarrow(ctx);
    if (narrow && name !== "inbox") {
      throw beyondInbox("Adding to another page than the inbox requires docs:write");
    }
    const before = await madeBefore(ctx, input);
    if (before) return before;
    const markdown = input.markdown.endsWith("\n") ? input.markdown : `${input.markdown}\n`;
    // Someone who names another inbox chose where it goes.
    const taker =
      input.title && input.type && input.route && name === "inbox"
        ? (await takers(ctx, input.workspaceId)).find((t) => t.rule.type === input.type)
        : undefined;
    if (taker && input.title && ctx.tx.databases) {
      const { database, doc, rule } = taker;
      const properties = await ctx.tx.databases.properties(database.id);
      const { values, own } = placeFields(
        {
          ...input.properties,
          ...(input.url ? { Link: input.url } : {}),
          ...(input.type ? { Type: input.type } : {}),
        },
        rule,
        properties,
      );
      if (narrow) {
        const byKey = properties.map((p) => [p.key, values[p.id]] as const);
        await refuseBackLinks(ctx, database.id, { ...own, ...Object.fromEntries(byKey) });
      }
      const page = (await ctx.exec("doc.create", {
        workspaceId: input.workspaceId,
        parentId: database.id,
        title: input.title,
        ...(input.id ? { id: input.id } : {}),
        markdown,
        ...(Object.keys(own).length ? { properties: own } : {}),
      })) as Document;
      for (const p of properties) {
        if (p.type === "uniqueId") {
          values[p.id] = await ctx.tx.databases.nextUniqueId(database.id, p.key);
        }
      }
      if (Object.keys(values).length > 0) {
        await ctx.exec("database.setValues", {
          databaseId: database.id,
          rowIds: [page.id],
          set: values,
        });
      }
      for (const file of input.attachments ?? []) {
        await ctx.exec("attachment.create", {
          workspaceId: input.workspaceId,
          documentId: page.id,
          ...file,
        });
      }
      return {
        inboxId: database.id,
        documentId: page.id,
        created: true,
        destination: { id: database.id, title: doc.title },
      };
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
        ...(input.id ? { id: input.id } : {}),
        markdown,
        ...(Object.keys(properties).length ? { properties } : {}),
      })) as Document;
      for (const file of input.attachments ?? []) {
        await ctx.exec("attachment.create", {
          workspaceId: input.workspaceId,
          documentId: page.id,
          ...file,
        });
      }
      return {
        inboxId: inbox.id,
        documentId: page.id,
        created: true,
        destination: { id: inbox.id, title: inbox.title },
      };
    }

    const text = input.url ? `${input.markdown} ${input.url}` : input.markdown;
    const body = (await ctx.tx.bodies.get(inbox.id))?.markdown ?? "";
    await ctx.exec("doc.updateBody", {
      id: inbox.id,
      markdown: appendTo(body, captureLine(text, input.time)),
    });
    return {
      inboxId: inbox.id,
      documentId: inbox.id,
      created: false,
      destination: { id: inbox.id, title: inbox.title },
    };
  },
};
