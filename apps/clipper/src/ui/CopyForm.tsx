// The popup without a connection: the same preview as saving, with Copy as Markdown as the action,
// so the clipper works with no account and no app.
import type { CaptureType } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";
import { InformationRegular, Link, Select, SelectItem, TextField } from "@lydie/ui";
import type { ReactNode } from "react";
import { useState } from "react";

import { buildClip, TYPE_LABELS, typesFor } from "../clip/build.ts";
import { settledClipText, useCopyAction } from "./copy-action.ts";
import { CopyButton } from "./CopyButton.tsx";
import { useSettledPage } from "./settled-page.ts";
import type { TabRead } from "./tab.ts";

const PREVIEW_CHARS = 1200;

type Props = {
  read: Extract<TabRead, { kind: "page" }>;
  // Beside the button: what else the clipper can do (connect it to Lydie).
  note?: ReactNode;
};

export function CopyForm({ read, note }: Props) {
  const { page, pending: reading } = useSettledPage(read.page, read.settled);
  const types = typesFor(page);
  const [type, setType] = useState<CaptureType>(types[0] ?? "bookmark");
  const [title, setTitle] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clip = buildClip(page, type, htmlToMarkdown);
  const shownTitle = title ?? clip.title;
  const { status, copy } = useCopyAction(
    () => settledClipText(read.settled, type, shownTitle),
    setError,
  );
  const entries = Object.entries(clip.properties);
  const notice = read.unread
    ? "The page couldn’t be read, so it’s copied as a link."
    : clip.partial
      ? "Only part of this article is on the page. Sign in to the site to copy all of it."
      : null;

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Mod+Enter in any field copies
    <form
      className="flex flex-col gap-3 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        copy();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) copy();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-sm font-medium text-gray-900">Copy this page</h1>
        <Select
          aria-label="Copy as"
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
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 text-xs text-gray-500">{note}</div>
        <CopyButton status={status} onPress={copy} variant="primary" />
      </div>
    </form>
  );
}

export function ConnectNote() {
  return (
    <Link variant="secondary" onPress={() => void chrome.runtime.openOptionsPage()}>
      Connect to Lydie
    </Link>
  );
}
