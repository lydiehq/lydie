// `/` menu entries beyond the editor's blocks: a new sub-page, upload, link or embed a page, today's date, and the
// registry's commands that act on the open document (the rest, such as "Collapse all documents",
// belong to the palette). Ranking (fuzzy, recently used first) is the editor view's.
import {
  definePlugin,
  describeSkippedFiles,
  docIdOf,
  docPickerItem,
  fuzzyScore,
  useApp,
  useBackend,
  useQuery,
} from "@lydie/plugin-api";
import type { AppApi, SlashCommandItem } from "@lydie/plugin-api";
import type { Editor } from "@lydie/plugin-api/editor";
import {
  AddRegular,
  FileRegular,
  Link2Regular,
  PickerDialog,
  PicRegular,
} from "@lydie/plugin-api/ui";
import type { PickerItem } from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { fileDrop } from "./file-drop.ts";
import { storeFiles } from "./upload.ts";

type PickProps = { title: string; onPick: (title: string) => void };

const RECENT_SHOWN = 5;

// Pick a document by title (for "Link to page" and "Embed page"). Before typing: the recently
// changed ones, leaving out the open document.
function DocPicker({ close, props }: { close: () => void; props: unknown }) {
  const { title, onPick } = props as PickProps;
  const app = useApp();
  const backend = useBackend();
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<PickerItem[]>([]);
  const current = activeDocId(app);
  const recent = useQuery(
    "doc.recent",
    query.trim() ? null : { workspaceId: backend.info.workspaceId, limit: RECENT_SHOWN + 1 },
  );
  const recentItems = recent.data
    .filter((d) => d.id !== current)
    .slice(0, RECENT_SHOWN)
    .map((d) => docPickerItem(d, { group: "Recent" }));
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    let live = true;
    void backend
      .query("doc.search", { workspaceId: backend.info.workspaceId, text: q, limit: 20 })
      .then((hits) => {
        if (!live) return;
        const ranked = hits
          .map((h) => ({ h, s: fuzzyScore(q, h.title) ?? -1000 }))
          .sort((a, b) => b.s - a.s);
        setItems(ranked.map(({ h }) => docPickerItem(h)));
      })
      .catch(() => live && setItems([]));
    return () => {
      live = false;
    };
  }, [backend, query]);
  return (
    <PickerDialog
      label={title}
      placeholder="Find a document"
      query={query}
      onQueryChange={setQuery}
      items={
        !query.trim()
          ? recentItems
          : !items.some((i) => i.title === query.trim())
            ? [
                ...items,
                {
                  id: "new",
                  title: query.trim(),
                  subtitle: "Link to a new note",
                  icon: <AddRegular />,
                },
              ]
            : items
      }
      emptyText={query ? "No documents" : "Type to search"}
      onClose={close}
      onSelect={(item) => {
        close();
        onPick(item.title);
      }}
    />
  );
}

// The title of a new sub-page ("Page"): asked first, as links find pages by title.
function NewPagePrompt({ close, props }: { close: () => void; props: unknown }) {
  const { onPick } = props as Pick<PickProps, "onPick">;
  const [query, setQuery] = useState("");
  const title = query.trim();
  return (
    <PickerDialog
      label="New page"
      placeholder="Page title"
      query={query}
      onQueryChange={setQuery}
      items={
        title
          ? [{ id: "new", title, subtitle: "New page inside this one", icon: <AddRegular /> }]
          : []
      }
      emptyText="Type a title"
      onClose={close}
      onSelect={(item) => {
        close();
        onPick(item.title);
      }}
    />
  );
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// The open document, for attachments.
function activeDocId(app: AppApi): string | null {
  return docIdOf(app.activeTab()?.path);
}

// The document an editor shows (its doc view's `data-doc-id`): a file dropped into a pane that
// is not the focused one belongs to that pane's page.
function docIdOfEditor(editor: Editor): string | null {
  if (editor.isDestroyed) return null;
  const view = editor.view.dom.closest("[data-doc-id]");
  return view?.getAttribute("data-doc-id") ?? null;
}

function pickFiles(accept: string): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = true;
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}

// Adds files as attachments and embeds them (`![[name.png]]`, as Obsidian does) at `at` (the
// selection by default; a drop passes where it landed), under names made unique (`storeFiles`).
// In a cloud workspace, files of a type its core refuses are skipped and named in one toast.
export async function uploadInto(
  app: AppApi,
  editor: Editor,
  files: readonly File[],
  at: number = editor.state.selection.from,
) {
  // The document may change while the files are read and stored: follow the position.
  const tracked = trackPosition(editor, at);
  try {
    await addAndEmbed(app, editor, files, tracked);
  } finally {
    tracked.stop();
  }
}

async function addAndEmbed(
  app: AppApi,
  editor: Editor,
  files: readonly File[],
  tracked: { get(): number },
) {
  const documentId = docIdOfEditor(editor) ?? activeDocId(app);
  const { filenames, skipped } = await storeFiles(app, files, documentId);
  const embeds = filenames.map((target) => ({ type: "embed", attrs: { target } }));
  const message = describeSkippedFiles(skipped);
  if (message) app.notify({ title: message, kind: "warning" });
  if (embeds.length && !editor.isDestroyed) {
    const pos = Math.min(tracked.get(), editor.state.doc.content.size);
    editor.chain().focus().insertContentAt(pos, embeds).run();
  }
}

// A position kept up to date with the editor's changes until `stop`.
function trackPosition(editor: Editor, at: number) {
  let pos = at;
  const onTransaction = ({
    transaction,
  }: {
    transaction: { mapping: { map(pos: number): number } };
  }) => {
    pos = transaction.mapping.map(pos);
  };
  editor.on("transaction", onTransaction);
  return { get: () => pos, stop: () => void editor.off("transaction", onTransaction) };
}

function upload(app: AppApi, editor: Editor, files: readonly File[], at?: number) {
  if (!files.length) return;
  void uploadInto(app, editor, files, at).catch((error: unknown) =>
    app.notify({ title: "Upload failed", description: String(error), kind: "error" }),
  );
}

function items(app: AppApi): SlashCommandItem[] {
  const base: SlashCommandItem[] = [
    {
      id: "page",
      title: "Page",
      description: "A new page inside this one",
      keywords: ["page", "subpage", "sub-page", "new page", "nest", "child"],
      group: "Basic",
      icon: <FileRegular />,
      run: (editor) => {
        if (!editor.can().insertSubPage("")) return;
        app.overlays.open("slash-menu.new-page", {
          onPick: (title: string) => editor.chain().focus().insertSubPage(title).run(),
        } satisfies Pick<PickProps, "onPick">);
      },
    },
    {
      id: "upload",
      title: "Image or file",
      description: "Upload and embed an attachment",
      keywords: ["image", "upload", "attachment", "file", "picture"],
      group: "Media",
      icon: <PicRegular />,
      run: (editor) => {
        void pickFiles("*/*").then((files) => upload(app, editor, files));
      },
    },
    {
      id: "linkPage",
      title: "Link to page",
      keywords: ["link", "wiki", "page", "note", "mention"],
      group: "Links",
      icon: <Link2Regular />,
      run: (editor) =>
        app.overlays.open("slash-menu.pick", {
          title: "Link to page",
          onPick: (target: string) =>
            editor.chain().focus().insertWikiLink({ target }).insertContent(" ").run(),
        } satisfies PickProps),
    },
    {
      id: "embedPage",
      title: "Embed page",
      description: "Show another note here",
      keywords: ["embed", "transclude", "include"],
      group: "Links",
      icon: <Link2Regular />,
      run: (editor) =>
        app.overlays.open("slash-menu.pick", {
          title: "Embed page",
          onPick: (target: string) => editor.chain().focus().insertEmbed({ target }).run(),
        } satisfies PickProps),
    },
    {
      id: "date",
      title: "Today's date",
      keywords: ["date", "today", "now"],
      group: "Insert",
      run: (editor) => editor.chain().focus().insertContent(today()).run(),
    },
  ];
  // Commands on the open document (rename, share, full width, …). Shown only when typing a query.
  const commands = app
    .commands()
    .filter((c) => c.enabled && c.scope === "document")
    .map((c): SlashCommandItem => ({
      id: `command:${c.id}`,
      title: c.title,
      group: "Commands",
      ...(c.group ? { keywords: [c.group] } : {}),
      run: () => void app.runCommand(c.id),
    }));
  return [...base, ...commands];
}

export const slashMenuPlugin = definePlugin({
  id: "slash-menu",
  name: "Slash menu",
  description:
    "New pages, uploads, page links and embeds, the date and document commands in the / menu.",
  activate(ctx) {
    ctx.overlays.register({ id: "slash-menu.pick", component: DocPicker });
    ctx.overlays.register({ id: "slash-menu.new-page", component: NewPagePrompt });
    ctx.editor.register({
      slashItems: () => items(ctx.app),
      // Files pasted or dropped into a page: the same upload, where they land.
      extensions: () => [
        fileDrop({ upload: (editor, files, at) => upload(ctx.app, editor, files, at) }),
      ],
    });
  },
});

export default slashMenuPlugin;
