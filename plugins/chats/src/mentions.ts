// "@" in the message box: the pages it can point at, and the sections of the pages that are open.
// A mention is text the person can read ("@Meeting notes", "@Plan#Budget") plus the page's id,
// which the agent is given so it reads that page and not one it found by name.
import { docIdOf, fuzzyScore } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import type { ChatMention } from "@lydie/plugin-api/hosted";

export type MentionItem = ChatMention & {
  // Headings are listed under their page, by depth.
  level: number;
  // Where it comes from, for the list: an open page, one of its sections, or a search hit.
  from: "open" | "section" | "found";
};

// The "@…" being typed at the end of `before` (the text up to the caret): its start and what
// follows the "@". Null when the caret is not in one. A mention starts at the line's start or
// after a space, so an address like a@b is not one.
export function mentionQuery(
  before: string,
  mentions: readonly ChatMention[] = [],
): { start: number; query: string } | null {
  const match = /(?:^|\s)@([^@\n]{0,60})$/.exec(before);
  if (!match) return null;
  const query = match[1]!;
  // A space ends the word being typed: the list waits for the next letter. And what follows a
  // mention that is already in place is the message, not more of the mention.
  if (query.endsWith(" ")) return null;
  if (mentions.some((m) => query.startsWith(`${mentionText(m).slice(1)} `))) return null;
  return { start: match.index + match[0].indexOf("@"), query };
}

// How a mention reads in the message.
export const mentionText = (mention: ChatMention) =>
  mention.heading ? `@${mention.title}#${mention.heading}` : `@${mention.title}`;

// `text` with the "@…" at `start`..`caret` replaced by the mention, and where the caret goes.
export function insertMention(
  text: string,
  start: number,
  caret: number,
  mention: ChatMention,
): { text: string; caret: number } {
  const inserted = `${mentionText(mention)} `;
  return {
    text: text.slice(0, start) + inserted + text.slice(caret).replace(/^ /, ""),
    caret: start + inserted.length,
  };
}

// The mentions still written in the message (one that was typed over is dropped), once each.
export function mentionsIn(text: string, mentions: readonly ChatMention[]): ChatMention[] {
  const kept = new Map<string, ChatMention>();
  for (const mention of mentions) {
    if (text.includes(mentionText(mention))) kept.set(mentionText(mention), mention);
  }
  return [...kept.values()];
}

const LIMIT = 8;

// Ranks what is open against what was typed after "@": better matches first, a page before its
// sections on a tie. An empty query keeps the order (open pages, each with its sections).
export function rankMentions(items: readonly MentionItem[], query: string): MentionItem[] {
  const q = query.trim();
  if (!q) return items.slice(0, LIMIT);
  return items
    .flatMap((item, index) => {
      const score = fuzzyScore(q, item.heading ?? item.title);
      return score === null ? [] : [{ item, score, index }];
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, LIMIT)
    .map((entry) => entry.item);
}

// What "@" offers for `query`: the open pages and their sections, then pages found by title or
// text when something was typed.
export async function mentionItems(app: AppApi, query: string): Promise<MentionItem[]> {
  const { backend } = app;
  // The pages on screen first, then the other tabs'.
  const tabs = app.tabs().toSorted((a, b) => Number(b.isActive) - Number(a.isActive));
  const openIds = [...new Set(tabs.flatMap((tab) => docIdOf(tab.path) ?? []))].slice(0, 6);
  const open = (
    await Promise.all(
      openIds.map(async (id): Promise<MentionItem[]> => {
        const [row] = await backend.query("doc.get", { id, includeBody: true }).catch(() => []);
        if (!row || row.document.deletedAt) return [];
        const { title } = row.document;
        const headings = app.editor.outline(row.body?.markdown ?? "").headings;
        return [
          { id, title, level: 0, from: "open" },
          ...headings
            .filter((heading) => heading.text.trim())
            .map((heading): MentionItem => ({
              id,
              title,
              heading: heading.text.trim(),
              level: heading.level,
              from: "section",
            })),
        ];
      }),
    )
  ).flat();
  const ranked = rankMentions(open, query);
  const text = query.trim();
  if (!text || ranked.length >= LIMIT) return ranked;
  const hits = await backend
    .query("doc.search", { workspaceId: app.workspace.workspaceId, text, limit: LIMIT })
    .catch(() => []);
  const listed = new Set(ranked.filter((item) => !item.heading).map((item) => item.id));
  const found = hits
    .filter((hit) => !listed.has(hit.id))
    .map((hit): MentionItem => ({ id: hit.id, title: hit.title, level: 0, from: "found" }));
  return [...ranked, ...found].slice(0, LIMIT);
}
