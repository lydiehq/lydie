// Finding a document by title: the quick switcher and Home's find box read and score titles the
// same way.
import { fuzzyScoreLower } from "./fuzzy.ts";
import { pageIconOf } from "./page-icon.tsx";
import type { AppApi, OpenGesture, OpenOptions } from "./plugin.ts";

export type FindCandidate = {
  id: string;
  title: string;
  // The folders above it, "Work / Projects" (four at most).
  path: string;
  icon?: string | null;
  updatedAt?: string;
  // Lowercased once (`withFindKeys`) rather than on every keystroke.
  keys?: FindKeys;
};

type FindKeys = { title: string; full: string | null };

const keysOf = (c: FindCandidate): FindKeys => ({
  title: c.title.toLowerCase(),
  full: c.path ? `${c.path} / ${c.title}`.toLowerCase() : null,
});

export const withFindKeys = (c: FindCandidate): FindCandidate => ({ ...c, keys: keysOf(c) });

// Every document's title with its folder path, read once (one query, no watch).
export async function loadFindCandidates(app: AppApi): Promise<FindCandidate[]> {
  // The query, not the `doc.listTree` operation: that checks every row against its schema, which
  // takes longer than reading them in a large workspace.
  const entries = await app.backend.query("doc.tree", {
    workspaceId: app.workspace.workspaceId,
  });
  const titles = new Map(entries.map((e) => [e.id, e.title]));
  const parents = new Map(entries.map((e) => [e.id, e.parentId]));
  return entries.map((e) => {
    const path: string[] = [];
    for (let p = e.parentId; p && path.length < 4; p = parents.get(p) ?? null)
      path.unshift(titles.get(p) ?? "");
    return withFindKeys({
      id: e.id,
      title: e.title,
      path: path.join(" / "),
      icon: pageIconOf(e.properties),
      updatedAt: e.updatedAt,
    });
  });
}

// How well `query` (trimmed and lowercased) matches a candidate: its title, or its path and title
// ("work/road" finds Roadmap in Work), the path match counting less. The title ends the full
// text, so what does not match the full text does not match the title either.
export function findScore(query: string, c: FindCandidate): number | null {
  const keys = c.keys ?? keysOf(c);
  if (keys.full === null) return fuzzyScoreLower(query, keys.title);
  const full = fuzzyScoreLower(query, keys.full);
  if (full === null) return null;
  const title = fuzzyScoreLower(query, keys.title);
  return title === null ? full - 150 : Math.max(title, full - 150);
}

// Enter on a result: here. Mod+Enter: a new tab. Mod+Alt+Enter or Shift+Enter: to the side.
export function enterMode(app: AppApi, event: OpenGesture): OpenOptions["mode"] {
  if (event.shiftKey && !(event.metaKey || event.ctrlKey)) return "split";
  const mode = app.modeFor({ ...event, button: 0 });
  return mode === "tab" || mode === "split" ? mode : "replace";
}

// The `<mark>` runs of a search snippet, as text parts (never parsed as HTML).
export function snippetParts(snippet: string): { text: string; mark: boolean }[] {
  const parts: { text: string; mark: boolean }[] = [];
  const pattern = /<mark>([\s\S]*?)<\/mark>/g;
  let at = 0;
  for (const match of snippet.matchAll(pattern)) {
    if (match.index > at) parts.push({ text: snippet.slice(at, match.index), mark: false });
    if (match[1]) parts.push({ text: match[1], mark: true });
    at = match.index + match[0].length;
  }
  if (at < snippet.length) parts.push({ text: snippet.slice(at), mark: false });
  return parts;
}
