import {
  definePlugin,
  docIdOf,
  docPath,
  docPickerItem,
  fuzzyScore,
  pageIconOf,
  prefetchDoc,
  useApp,
  useBackend,
} from "@lydie/plugin-api";
import type { AppApi, OpenOptions } from "@lydie/plugin-api";
import { FileSearchRegular, PickerDialog } from "@lydie/plugin-api/ui";
import type { PickerItem, PickerSelectEvent } from "@lydie/plugin-api/ui";
import { useDeferredValue, useEffect, useState } from "react";

import { parseQuery, rank, recordOpen, withKeys } from "./ranking.ts";
import type { Candidate, Usage } from "./ranking.ts";

const USAGE_KEY = "usage";

// Titles with their folder path, read once per opening of the switcher (one query, no watch).
async function loadCandidates(app: AppApi): Promise<Candidate[]> {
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
    return withKeys({
      id: e.id,
      title: e.title,
      path: path.join(" / "),
      icon: pageIconOf(e.properties),
      updatedAt: e.updatedAt,
    });
  });
}

// Enter: here. Mod+Enter: a new tab. Mod+Alt+Enter (or Shift+Enter, as before): to the side.
function modeOf(app: AppApi, event: PickerSelectEvent): OpenOptions["mode"] {
  if (event.shiftKey && !(event.metaKey || event.ctrlKey)) return "split";
  const mode = app.modeFor({ ...event, button: 0 });
  return mode === "replace" || mode === "tab" || mode === "split" ? mode : "replace";
}

type Heading = { docId: string; text: string; level: number };

// Headings of one document (the active one, or the best match for the text before `#`).
function useHeadings(app: AppApi, docQuery: string | null, candidates: Candidate[] | null) {
  const [state, setState] = useState<{ key: string; headings: Heading[] } | null>(null);
  const key = docQuery === null ? "" : `${docQuery}`;
  useEffect(() => {
    if (docQuery === null || !candidates) return;
    let live = true;
    const id = docQuery
      ? (rank(candidates, docQuery, {}, 0, 1)[0]?.id ?? null)
      : docIdOf(app.activeTab()?.path);
    if (!id) {
      setState({ key, headings: [] });
      return;
    }
    void app.backend.query("doc.get", { id, includeBody: true }).then((rows) => {
      if (!live) return;
      const outline = app.editor.outline(rows[0]?.body?.markdown ?? "");
      setState({
        key,
        headings: outline.headings.map((h) => ({ docId: id, text: h.text, level: h.level })),
      });
    });
    return () => {
      live = false;
    };
  }, [app, docQuery, candidates, key]);
  return state?.key === key ? state.headings : null;
}

function QuickSwitcher({ close }: { close: () => void; props: unknown }) {
  const app = useApp();
  const backend = useBackend();
  const [typed, setQuery] = useState("");
  // The field shows each key at once; ranking thousands of titles may lag a keystroke behind.
  // Commands and headings are few: they follow the field at once, so Enter never meets an
  // earlier query's list (or its "Searching…").
  const deferred = useDeferredValue(typed);
  const query = parseQuery(typed).kind === "docs" ? deferred : typed;
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [now] = useState(() => Date.now());
  // Read once: opens are recorded when a document becomes the focused tab, after this closes.
  const [usage] = useState(() => app.storage.get<Usage>(USAGE_KEY) ?? {});
  const parsed = parseQuery(query);
  const headings = useHeadings(app, parsed.kind === "headings" ? parsed.doc : null, candidates);

  useEffect(() => {
    let live = true;
    void loadCandidates(app).then((list) => {
      if (live) setCandidates(list);
    });
    return () => {
      live = false;
    };
  }, [app]);

  // The items for a query. The list shows the deferred query's; Enter right after typing uses the
  // typed text's, so it never opens a result for text the field no longer shows.
  function itemsFor(text: string): PickerItem[] {
    const q = parseQuery(text);
    if (q.kind === "commands") {
      return app
        .commands()
        .filter((c) => c.enabled)
        .map((c) => ({ c, s: fuzzyScore(q.text, c.title) }))
        .filter((x) => x.s !== null)
        .sort((a, b) => b.s! - a.s!)
        .slice(0, 50)
        .map(({ c }) => ({
          id: `command:${c.id}`,
          title: c.title,
          ...(c.group ? { subtitle: c.group } : {}),
          ...(c.keybindings[0] ? { hint: app.formatKeybinding(c.keybindings[0]) } : {}),
        }));
    }
    if (q.kind === "headings") {
      // Headings are loaded for the deferred query's document only.
      if (parsed.kind !== "headings" || parsed.doc !== q.doc) return [];
      return (headings ?? [])
        .map((h, i) => ({ h, i, s: q.text ? fuzzyScore(q.text, h.text) : 0 }))
        .filter((x) => x.s !== null)
        .sort((a, b) => (q.text ? b.s! - a.s! : a.i - b.i))
        .map(({ h, i }) => ({
          id: `heading:${h.docId}:${i}`,
          title: h.text,
          subtitle: `H${h.level}`,
        }));
    }
    const ranked = rank(candidates ?? [], text, usage, now);
    const list: PickerItem[] = ranked.map((c) =>
      docPickerItem(
        { id: c.id, title: c.title, properties: c.icon ? { icon: c.icon } : null },
        c.path ? { subtitle: c.path } : {},
      ),
    );
    const title = text.trim();
    if (title && candidates && !ranked.some((c) => c.title.toLowerCase() === title.toLowerCase())) {
      list.push({ id: "create", title: `Create “${title}”` });
    }
    return list;
  }

  const items = itemsFor(query);
  // Commands need no documents: they are listed (and Enter runs one) before the titles load.
  const isLoading =
    parsed.kind === "headings" ? headings === null : parsed.kind === "docs" && candidates === null;

  return (
    <PickerDialog
      label="Quick switcher"
      placeholder="Find or create a document · # headings · > commands"
      query={typed}
      onQueryChange={setQuery}
      items={items}
      onHighlight={(item) => {
        if (parsed.kind === "docs" && item.id !== "create") {
          void prefetchDoc(app.backend, item.id, app.services?.collab);
        }
      }}
      isLoading={isLoading}
      height="fixed"
      emptyText={
        parsed.kind === "commands"
          ? "No commands"
          : parsed.kind === "headings"
            ? "No headings"
            : "No documents"
      }
      footer={`Enter to open · ${app.formatKeybinding("Mod+Enter")} new tab · ${app.formatKeybinding("Mod+Alt+Enter")} to the side`}
      onClose={close}
      onSelect={(shown, event) => {
        // Still showing an earlier query's results: take the first result for what is typed.
        const item = typed === query ? shown : (itemsFor(typed)[0] ?? shown);
        const title = typed.trim();
        close();
        const mode = modeOf(app, event);
        if (item.id.startsWith("command:")) {
          void app.runCommand(item.id.slice("command:".length));
        } else if (item.id.startsWith("heading:")) {
          const [, docId, index] = item.id.split(":");
          const heading = headings?.[Number(index)];
          if (docId && heading) app.open(docPath(docId, { heading: heading.text }), { mode });
        } else if (item.id === "create") {
          void backend.ops.doc
            .create({ workspaceId: backend.info.workspaceId, title }, { scope: app.historyScope() })
            .then((doc) => app.openDoc(doc.id, { mode }));
        } else app.openDoc(item.id, { mode });
      }}
    />
  );
}

export const quickSwitcherPlugin = definePlugin({
  id: "quick-switcher",
  name: "Quick switcher",
  description:
    "Jump to any document by name or path, ranked by how often and how recently you open it; " +
    "# for headings, > for commands.",
  activate(ctx) {
    ctx.overlays.register({ id: "quick-switcher", component: QuickSwitcher });
    ctx.commands.register({
      id: "quick-switcher.open",
      title: "Open document…",
      icon: <FileSearchRegular />,
      group: "Navigation",
      keybinding: ["Mod+O", "Mod+P"],
      run: ({ app }) => app.overlays.open("quick-switcher"),
    });
    // Usage stats per device: every document that becomes the focused tab counts as an open.
    let lastDoc: string | null = null;
    return ctx.app.subscribeActiveTab(() => {
      const id = docIdOf(ctx.app.activeTab()?.path);
      if (!id || id === lastDoc) return;
      lastDoc = id;
      ctx.app.storage.set(
        USAGE_KEY,
        recordOpen(ctx.app.storage.get<Usage>(USAGE_KEY) ?? {}, id, Date.now()),
      );
    });
  },
});

export default quickSwitcherPlugin;
