// Settings navigation without React: grouping and ordering the contributed pages, search, and the
// `settings/<page>/<path>` URLs that deep-link into them.

import { compareNames } from "@lydie/plugin-api";

export type SectionEntry = { title: string; keywords?: readonly string[] };

export type PageEntry = {
  id: string;
  title: string;
  order?: number;
  group?: string;
  description?: string;
  keywords?: readonly string[];
  sections?: readonly SectionEntry[];
  pluginId: string;
};

// What placing a page in the navigation needs.
type Placed = Pick<PageEntry, "id" | "title" | "order" | "group">;

// Groups in navigation order, by what a setting belongs to: "Workspace" is the workspace that is
// open, the same for everyone in it; "Personal" is the person, whatever workspace is open (their
// account, how Lydie looks and its keys); "App" is Lydie itself and what plugs into it. A page's
// own group outside this list comes after them.
export const GROUP_ORDER = ["Workspace", "Personal", "App"];
const DEFAULT_GROUP = "App";

export type PageGroup<P extends Placed> = { title: string; pages: P[] };

export function groupPages<P extends Placed>(pages: readonly P[]): PageGroup<P>[] {
  const groups = new Map<string, P[]>();
  for (const page of pages) {
    const title = page.group ?? DEFAULT_GROUP;
    let list = groups.get(title);
    if (!list) groups.set(title, (list = []));
    list.push(page);
  }
  const rank = (title: string) => {
    const index = GROUP_ORDER.indexOf(title);
    return index === -1 ? GROUP_ORDER.length : index;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || compareNames(a, b))
    .map(([title, list]) => ({
      title,
      pages: list.sort(
        (a, b) => (a.order ?? 100) - (b.order ?? 100) || compareNames(a.title, b.title),
      ),
    }));
}

// Pages in navigation order, flattened.
export function orderedPages<P extends Placed>(pages: readonly P[]): P[] {
  return groupPages(pages).flatMap((g) => g.pages);
}

export type SearchResult<P extends PageEntry> = {
  page: P;
  // The page's sections that match, in the page's order.
  sections: readonly SectionEntry[];
  // What Enter opens: one of them, or the page itself.
  open: SectionEntry | null;
};

// The pages and sections matching a query, best first. Every word must appear in the page's title,
// group, description or keywords, or in one section's title or keywords (with its page's title:
// "general theme"). A page is also a result for its sections alone.
export function searchSettings<P extends PageEntry>(
  pages: readonly P[],
  query: string,
): SearchResult<P>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const ordered = orderedPages(pages);
  if (words.length === 0) return ordered.map((page) => ({ page, sections: [], open: null }));
  const inAll = (text: string) => words.every((w) => text.includes(w));
  const scored = ordered.flatMap((page) => {
    const title = page.title.toLowerCase();
    const haystack = [title, page.group ?? "", page.description ?? "", ...(page.keywords ?? [])]
      .join(" ")
      .toLowerCase();
    const sections = (page.sections ?? []).filter((section) => {
      const own = [section.title, ...(section.keywords ?? [])].join(" ").toLowerCase();
      return words.some((w) => own.includes(w)) && inAll(`${title} ${own}`);
    });
    if (!inAll(haystack) && sections.length === 0) return [];
    // Page titles first, then section titles, each by where the first word starts in them.
    if (inAll(title)) {
      return [{ result: { page, sections, open: null }, score: title.indexOf(words[0]!) }];
    }
    const named = sections.find((section) => inAll(section.title.toLowerCase()));
    return [
      {
        result: { page, sections, open: named ?? sections[0] ?? null },
        score: named ? 500 + named.title.toLowerCase().indexOf(words[0]!) : 1000,
      },
    ];
  });
  return scored.sort((a, b) => a.score - b.score).map((s) => s.result);
}

// The page to show for a requested id: it, else the first page.
export function resolvePage<P extends Placed>(pages: readonly P[], id: string | null): P | null {
  const ordered = orderedPages(pages);
  return (id ? ordered.find((p) => p.id === id) : undefined) ?? ordered[0] ?? null;
}

export type SettingsLocation = { page: string | null; path: string | null };

// The settings' place in the app's URL, below its base:
// `settings/team/members/u1` → { page: "team", path: "members/u1" }.
export function parseSettingsPath(path: string): SettingsLocation | null {
  const match = /^settings(?:\/([^/]+)(?:\/(.+?))?)?\/?$/.exec(path);
  if (!match) return null;
  try {
    return {
      page: match[1] ? decodeURIComponent(match[1]) : null,
      path: match[2] ? match[2].split("/").map(decodeURIComponent).join("/") : null,
    };
  } catch {
    return null;
  }
}

export function settingsPath(page: string | null, path: string | null): string {
  if (!page) return "settings";
  const tail = path
    ? `/${path
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/")}`
    : "";
  return `settings/${encodeURIComponent(page)}${tail}`;
}
