// The toolbar popup: what the page will be saved as (type, title, properties, the start of the
// body), and a button that adds it to the inbox (or copies it as Markdown).
import type { CaptureType } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";
import {
  Button,
  EmptyState,
  InformationRegular,
  LoadingState,
  Select,
  SelectItem,
  TextField,
} from "@lydie/ui";
import { useEffect, useState } from "react";

import { buildClip, TYPE_LABELS, typesFor } from "../clip/build.ts";
import type { Connection } from "../connection.ts";
import { capture } from "../connection.ts";
import { loadConnection } from "../storage.ts";
import { settledClipText } from "./copy-action.ts";
import { CopyAsMarkdown } from "./CopyButton.tsx";
import { ConnectNote, CopyForm } from "./CopyForm.tsx";
import { useSettledPage } from "./settled-page.ts";
import { readActiveTab } from "./tab.ts";
import type { TabRead } from "./tab.ts";

type Save =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string };

// How much of the body the preview shows.
const PREVIEW_CHARS = 1200;

export function Popup() {
  const [connection, setConnection] = useState<Connection | null | undefined>(undefined);
  const [read, setRead] = useState<TabRead | null>(null);

  useEffect(() => {
    void loadConnection().then(setConnection);
    void readActiveTab().then(setRead);
  }, []);

  if (connection === undefined || read === null) return <LoadingState label="Reading the page" />;
  if (connection === null && read.kind === "page")
    return <CopyForm read={read} note={<ConnectNote />} />;
  if (connection === null) {
    return (
      <EmptyState
        title="Connect the clipper to Lydie"
        description="Paste a clipper key from Settings → Agents & API in Lydie."
        action={
          <Button size="sm" onPress={() => void chrome.runtime.openOptionsPage()}>
            Open settings
          </Button>
        }
      />
    );
  }
  if (read.kind === "unsupported") {
    return (
      <EmptyState
        title="This page can’t be clipped"
        description="The browser keeps its own pages and the extension store closed to extensions."
      />
    );
  }
  return <ClipForm connection={connection} read={read} />;
}

function ClipForm({
  connection,
  read,
}: {
  connection: Connection;
  read: Extract<TabRead, { kind: "page" }>;
}) {
  const { page, pending: reading } = useSettledPage(read.page, read.settled);
  const types = typesFor(page);
  const [type, setType] = useState<CaptureType>(types[0] ?? "bookmark");
  // null: the type's own title (a recipe's name, the page's title).
  const [title, setTitle] = useState<string | null>(null);
  const [save, setSave] = useState<Save>({ kind: "idle" });
  const clip = buildClip(page, type, htmlToMarkdown);
  const shownTitle = title ?? clip.title;
  const entries = Object.entries(clip.properties);
  const notice = read.unread
    ? "The page couldn’t be read, so it’s saved as a link."
    : clip.partial
      ? "Only part of this article is on the page. Sign in to the site to save all of it."
      : null;

  const submit = () => {
    if (save.kind === "saving" || save.kind === "saved") return;
    setSave({ kind: "saving" });
    // A video saved while its transcript is on the way waits for it.
    void read.settled
      .then((latest) => buildClip(latest, type, htmlToMarkdown))
      .then((ready) => capture(connection, { ...ready, title: shownTitle }))
      .then(() => setSave({ kind: "saved" }))
      .catch((error: unknown) =>
        setSave({ kind: "error", message: error instanceof Error ? error.message : String(error) }),
      );
  };

  if (save.kind === "saved") {
    return (
      <EmptyState
        title="Saved to your inbox"
        description={shownTitle}
        action={
          <Button size="sm" variant="secondary" onPress={() => window.close()}>
            Done
          </Button>
        }
      />
    );
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Mod+Enter in any field saves
    <form
      className="flex flex-col gap-3 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-sm font-medium text-gray-900">Save to Lydie</h1>
        <Select
          aria-label="Save as"
          size="sm"
          className="w-32"
          selectedKey={type}
          onSelectionChange={(key) => {
            setType(key as CaptureType);
            setTitle(null);
          }}
        >
          {types.map((t) => (
            <SelectItem key={t} id={t}>
              {TYPE_LABELS[t]}
            </SelectItem>
          ))}
        </Select>
      </div>
      <TextField label="Title" size="sm" value={shownTitle} onChange={setTitle} autoFocus />
      {entries.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {entries.map(([key, value]) => (
            <div key={key} className="contents">
              <dt className="text-gray-500">{key}</dt>
              <dd className="truncate text-gray-800">
                {Array.isArray(value) ? value.join(", ") : String(value)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {notice && (
        <p className="flex items-start gap-1.5 text-xs text-gray-600">
          <InformationRegular className="mt-px size-3.5 shrink-0 text-gray-500" />
          {notice}
        </p>
      )}
      {type === "video" && page.video?.provider === "youtube" && !page.video.transcript && (
        <output className="block text-xs text-gray-500">
          {reading
            ? "Reading the transcript…"
            : page.video.live
              ? "A live stream has no transcript yet."
              : "This video has no transcript."}
        </output>
      )}
      <section
        aria-label="Preview"
        className="max-h-56 overflow-y-auto rounded-lg bg-gray-950/4 p-2 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap text-gray-700"
      >
        {clip.markdown.length > PREVIEW_CHARS
          ? `${clip.markdown.slice(0, PREVIEW_CHARS)}…`
          : clip.markdown}
      </section>
      {save.kind === "error" && (
        <p role="alert" className="text-xs text-red-600">
          {save.message}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <CopyAsMarkdown
          text={() => settledClipText(read.settled, type, shownTitle)}
          onError={(message) =>
            setSave((s) =>
              message ? { kind: "error", message } : s.kind === "error" ? { kind: "idle" } : s,
            )
          }
        />
        <Button type="submit" size="sm" isPending={save.kind === "saving"}>
          Save to inbox
        </Button>
      </div>
    </form>
  );
}
