// A whole page embedded in an editor (`![[Page]]`) is a synced block, as in Notion: the page's
// body edited in place, the same in every page that embeds it. While it is hovered or has the
// caret, an outline and a bar show where else it is used, copy it to paste as another synced copy,
// open its page, or unsync this copy (its content as ordinary blocks in its place).
import { DocIcon, syncedBlockClipboard, syncedContent, useApp, useQuery } from "@lydie/plugin-api";
import type { EmbedHost, OpenMode } from "@lydie/plugin-api";
import type { Editor } from "@lydie/plugin-api/editor";
import {
  Button,
  Copy2Regular,
  ExternalLinkRegular,
  Menu,
  MenuItem,
  MenuSection,
  MenuSeparator,
  MenuTrigger,
  More1Regular,
  Refresh2Regular,
  UnlinkRegular,
} from "@lydie/plugin-api/ui";
import { useState } from "react";

import { MiniDoc } from "./MiniDoc.tsx";

export function SyncedBlock({
  id,
  target,
  host,
  onOpen,
}: {
  id: string;
  // The text between the brackets, for copying.
  target: string;
  host: EmbedHost;
  onOpen: (mode: OpenMode) => void;
}) {
  const app = useApp();
  const [editor, setEditor] = useState<Editor | null>(null);
  const { data } = useQuery("doc.get", { id, includeBody: true });
  const entry = data[0];
  const backlinks = useQuery("doc.backlinks", { id });
  const sourceId = host.within.at(-1) ?? null;
  const places = uniquePlaces(backlinks.data.filter((b) => b.kind === "embed"));
  const others = places.filter((p) => p.id !== sourceId);
  const title = entry?.document.title || "Untitled";

  const copy = async () => {
    const { html, text } = syncedBlockClipboard(target);
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" }),
        }),
      ]);
    } catch {
      await navigator.clipboard.writeText(text);
    }
    app.notify({
      title: "Synced block copied",
      description: "Paste it in any page to show the same content there.",
      kind: "success",
    });
  };

  const unsync = () => {
    host.replaceWith(syncedContent(app, { editor, markdown: entry?.body?.markdown ?? "" }));
  };

  return (
    <div
      data-testid="synced-block"
      data-synced-block=""
      data-doc-id={id}
      className="group/synced relative -mx-2 rounded-md px-2 outline-2 [&_[data-doc-content]]:pb-0 outline-transparent transition-[outline-color] hover:outline-orange-400/35 focus-within:outline-orange-400/70"
    >
      <div
        role="toolbar"
        aria-label="Synced block"
        // Over the block's top edge, shown while it is hovered or has the caret.
        className="absolute -top-3.5 right-1 z-10 flex items-center gap-0.5 rounded-md border border-gray-950/8 bg-elevated p-0.5 opacity-0 shadow-sm transition-opacity group-hover/synced:opacity-100 group-focus-within/synced:opacity-100 has-[[data-pressed]]:opacity-100 has-[[aria-expanded=true]]:opacity-100"
      >
        <MenuTrigger>
          <Button variant="ghost" size="xs" className="gap-1 text-xs text-gray-600">
            <Refresh2Regular aria-hidden className="size-3.5 text-orange-500" />
            {others.length === 0
              ? "Synced block"
              : `Editing in ${String(others.length)} other ${others.length === 1 ? "page" : "pages"}`}
          </Button>
          <Menu placement="bottom end" popoverClassName="min-w-[240px]">
            <MenuSection title="Original">
              <MenuItem
                id="original"
                icon={<DocIcon properties={entry?.document.properties} />}
                onAction={() => onOpen("replace")}
              >
                {title}
              </MenuItem>
            </MenuSection>
            {places.length > 0 && <MenuSeparator />}
            {places.length > 0 && (
              <MenuSection title="Shown in" items={places}>
                {(place: Place) => (
                  <MenuItem
                    id={place.id}
                    icon={<DocIcon properties={null} id={place.id} />}
                    onAction={() => app.openDoc(place.id)}
                  >
                    {place.id === sourceId
                      ? `${place.title || "Untitled"} (this page)`
                      : place.title || "Untitled"}
                  </MenuItem>
                )}
              </MenuSection>
            )}
          </Menu>
        </MenuTrigger>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Copy and sync"
          onPress={() => void copy()}
        >
          <Copy2Regular className="size-3.5" />
        </Button>
        <MenuTrigger>
          <Button variant="ghost" size="icon-xs" aria-label="Synced block options">
            <More1Regular className="size-3.5" />
          </Button>
          <Menu placement="bottom end" popoverClassName="min-w-[200px]">
            <MenuItem id="open" icon={<ExternalLinkRegular />} onAction={() => onOpen("replace")}>
              Open original
            </MenuItem>
            {host.editable && (
              <MenuItem id="unsync" icon={<UnlinkRegular />} onAction={unsync}>
                Unsync
              </MenuItem>
            )}
          </Menu>
        </MenuTrigger>
      </div>
      <host.Body
        docId={id}
        readOnly={!host.editable}
        onEditor={setEditor}
        fallback={<Preview id={id} markdown={entry?.body?.markdown ?? null} />}
      />
    </div>
  );
}

type Place = { id: string; title: string };

function uniquePlaces(links: readonly { source: { id: string; title: string } }[]): Place[] {
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const { source } of links) {
    if (seen.has(source.id)) continue;
    seen.add(source.id);
    out.push({ id: source.id, title: source.title });
  }
  return out;
}

// What shows while the editor loads, and in read-only places: the body as this device has it.
function Preview({ id, markdown }: { id: string; markdown: string | null }) {
  const app = useApp();
  if (markdown === null) return <div className="h-10" aria-busy="true" />;
  const nodes = app.editor.fromMarkdown(markdown).content.content ?? [];
  return nodes.length ? (
    <div className="py-1" data-synced-preview={id}>
      <MiniDoc nodes={nodes} limit={40} />
    </div>
  ) : (
    <div className="h-10" />
  );
}

// An embed of a page it is drawn in, at any depth (A shows B, which shows A).
export function SelfEmbed() {
  return (
    <p data-testid="embed-cycle" className="px-1 py-2 text-xs text-gray-500">
      This page is already shown here, so it is not shown again inside itself.
    </p>
  );
}
