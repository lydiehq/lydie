// The toolbar popup: what the page will be saved as (type, title, properties, the start of the
// body), and one button that adds it to the inbox.
import { cutText } from "@lydie/contract";
import type { CaptureType } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";
import { Button, EmptyState, LoadingState, Select, SelectItem, TextField } from "@lydie/ui";
import { useEffect, useState } from "react";

import { buildClip, TYPE_LABELS, typesFor } from "../clip/build.ts";
import type { Connection } from "../connection.ts";
import { capture } from "../connection.ts";
import { copyImages, sha256 } from "../images.ts";
import { loadConnection } from "../storage.ts";
import { imageFetcher } from "./image-fetch.ts";
import { readActiveTab } from "./tab.ts";
import type { TabRead } from "./tab.ts";

type Save =
  | { kind: "idle" }
  | { kind: "saving"; copying?: { done: number; total: number } }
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
  if (read.kind === "error") {
    return <EmptyState title="The page could not be read" description={read.message} />;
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
  const types = typesFor(read.page);
  const [type, setType] = useState<CaptureType>(types[0] ?? "bookmark");
  // null: the type's own title (a recipe's name, the page's title).
  const [title, setTitle] = useState<string | null>(null);
  const [save, setSave] = useState<Save>({ kind: "idle" });
  const clip = buildClip(read.page, type, htmlToMarkdown);
  const shownTitle = title ?? clip.title;
  const entries = Object.entries(clip.properties);
  const thumbnail = type === "post" ? read.page.post?.images[0]?.src : undefined;

  const submit = () => {
    if (save.kind === "saving" || save.kind === "saved") return;
    setSave({ kind: "saving" });
    void copyImages(
      connection,
      { ...clip, title: shownTitle },
      {
        fetchImage: imageFetcher(read.tabId),
        hash: sha256,
        onProgress: (done, total) => setSave({ kind: "saving", copying: { done, total } }),
      },
    )
      .then((withImages) => {
        setSave({ kind: "saving" });
        return capture(connection, withImages);
      })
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
      {(entries.length > 0 || thumbnail) && (
        <div className="flex items-start gap-3">
          {thumbnail && (
            <img
              src={thumbnail}
              alt=""
              referrerPolicy="no-referrer"
              className="size-16 shrink-0 rounded-md bg-gray-950/4 object-cover"
            />
          )}
          <dl className="grid min-w-0 flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {entries.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-gray-500">{key}</dt>
                <dd className="truncate text-gray-800">
                  {Array.isArray(value) ? value.join(", ") : String(value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <section
        aria-label="Preview"
        className="max-h-56 overflow-y-auto rounded-lg bg-gray-950/4 p-2 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap text-gray-700"
      >
        {clip.markdown.length > PREVIEW_CHARS
          ? `${cutText(clip.markdown, PREVIEW_CHARS)}…`
          : clip.markdown}
      </section>
      {save.kind === "error" && (
        <p role="alert" className="text-xs text-red-600">
          {save.message}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        {save.kind === "saving" && save.copying && save.copying.total > 0 && (
          <p aria-live="polite" className="text-xs text-gray-500">
            Copying images {Math.min(save.copying.done + 1, save.copying.total)} of{" "}
            {save.copying.total}
          </p>
        )}
        <Button type="submit" size="sm" isPending={save.kind === "saving"}>
          Save to inbox
        </Button>
      </div>
    </form>
  );
}
