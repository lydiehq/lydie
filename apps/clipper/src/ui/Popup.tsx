// The toolbar popup: what the page will be saved as (type, title, properties, the start of the
// body), and a button that adds it to the inbox (or copies it as Markdown).
import type { CaptureType } from "@lydie/contract";
import { docUrlSegment } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";
import {
  Button,
  EmptyState,
  InformationRegular,
  LinkButton,
  LoadingState,
  Select,
  SelectItem,
  TextField,
} from "@lydie/ui";
import { useEffect, useState } from "react";

import { requestConnect } from "../auth/messages.ts";
import { ConnectError } from "../auth/oauth.ts";
import { buildClip, TYPE_LABELS, typesFor } from "../clip/build.ts";
import { CaptureError } from "../connection.ts";
import type { Connection } from "../connections.ts";
import { connectionLabel, loadConnections, preferredConnection, saveClip } from "../connections.ts";
import { copyImages, sha256 } from "../images.ts";
import { useDestinations } from "../native/destinations.ts";
import type { Destinations } from "../native/destinations.ts";
import { FoldersAction, SaveTo, ShowInLydie } from "../native/SaveTo.tsx";
import { settledClipText } from "./copy-action.ts";
import { CopyAsMarkdown } from "./CopyButton.tsx";
import { ConnectNote, CopyForm } from "./CopyForm.tsx";
import { imageFetcher } from "./image-fetch.ts";
import { useSettledPage } from "./settled-page.ts";
import { readActiveTab } from "./tab.ts";
import type { TabRead } from "./tab.ts";

type Save =
  | { kind: "idle" }
  | { kind: "saving"; copying?: { done: number; total: number } }
  | { kind: "saved"; where: string; link: string | null; folderId?: string }
  | { kind: "error"; message: string; reconnect: boolean };

// How much of the body the preview shows.
const PREVIEW_CHARS = 1200;

type Connections = { list: Connection[]; preferred: Connection | null };

async function loadAll(): Promise<Connections> {
  const list = await loadConnections();
  return { list, preferred: await preferredConnection(list) };
}

export function Popup() {
  const [connections, setConnections] = useState<Connections | undefined>(undefined);
  const [read, setRead] = useState<TabRead | null>(null);
  const destinations = useDestinations(!!connections?.preferred);

  useEffect(() => {
    void loadAll().then(setConnections);
    void readActiveTab().then(setRead);
  }, []);

  if (connections === undefined || read === null || destinations.status === null) {
    return <LoadingState label="Reading the page" />;
  }
  if (!connections.preferred && destinations.folders.length === 0) {
    return read.kind === "page" ? (
      <CopyForm
        read={read}
        note={
          <div className="flex flex-col items-start gap-1">
            <ConnectNote />
            <FoldersAction destinations={destinations} />
          </div>
        }
      />
    ) : (
      <NotConnected />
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
  return (
    <ClipForm
      connections={connections.list}
      preferred={connections.preferred}
      read={read}
      destinations={destinations}
    />
  );
}

// Sends the person to Lydie's sign-in window. The popup closes when it opens; the background
// opens the popup again once connected.
function startConnect(): Promise<string | null> {
  return requestConnect({ reopenPopup: true }).then(
    (reply) => (reply.ok || reply.reason === "cancelled" ? null : reply.message),
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

function NotConnected() {
  const [state, setState] = useState<{ waiting: boolean; error: string | null }>({
    waiting: false,
    error: null,
  });
  return (
    <EmptyState
      title="Save pages to Lydie"
      description={
        state.error ??
        "Connect the clipper to your Lydie workspace. It can add to your inbox and nothing else."
      }
      action={
        <div className="flex flex-col items-center gap-2">
          <Button
            size="sm"
            isPending={state.waiting}
            onPress={() => {
              setState({ waiting: true, error: null });
              void startConnect().then((error) => setState({ waiting: false, error }));
            }}
          >
            Connect to Lydie
          </Button>
          <Button size="sm" variant="ghost" onPress={() => void chrome.runtime.openOptionsPage()}>
            Other ways to connect
          </Button>
        </div>
      }
    />
  );
}

// The saved page in the web app, when the connection knows the workspace's address.
function savedLink(connection: Connection, documentId: string, title: string): string | null {
  const base = connection.workspace.url;
  return base ? `${base.replace(/\/$/, "")}/${docUrlSegment(documentId, title)}` : null;
}

function ClipForm({
  connections,
  preferred,
  read,
  destinations,
}: {
  connections: Connection[];
  preferred: Connection | null;
  read: Extract<TabRead, { kind: "page" }>;
  destinations: Destinations;
}) {
  const [targetId, setTargetId] = useState(preferred?.id);
  const target = connections.find((c) => c.id === targetId) ?? preferred;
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
  const thumbnail = type === "post" ? page.post?.images[0]?.src : undefined;

  const submit = () => {
    if (save.kind === "saving" || save.kind === "saved") return;
    setSave({ kind: "saving" });
    // A video saved while its transcript is on the way waits for it. Images are copied into the
    // workspace first, with the same token the clip is saved with.
    void read.settled
      .then((latest) => buildClip(latest, type, htmlToMarkdown))
      .then(async (ready) => {
        let link: string | null = null;
        const saved = await destinations.save({ ...ready, title: shownTitle }, async (clip) => {
          const output = await saveClip(target!, clip, undefined, {
            prepare: (to, clip) =>
              copyImages(to, clip, {
                fetchImage: imageFetcher(read.tabId),
                hash: sha256,
                onProgress: (done, total) => setSave({ kind: "saving", copying: { done, total } }),
              }).finally(() => setSave({ kind: "saving" })),
          });
          link = savedLink(target!, output.documentId, shownTitle);
          return output;
        });
        const where = saved.folderId ? saved.where : target?.workspace.name || "your inbox";
        setSave({
          kind: "saved",
          where,
          link,
          ...(saved.folderId ? { folderId: saved.folderId } : {}),
        });
      })
      .catch((error: unknown) =>
        setSave({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
          reconnect:
            (error instanceof ConnectError && error.reason === "revoked") ||
            (error instanceof CaptureError && error.reconnect),
        }),
      );
  };

  if (save.kind === "saved") {
    return (
      <EmptyState
        title={`Saved to ${save.where}`}
        description={shownTitle}
        action={
          <div className="flex items-center gap-2">
            {save.folderId && <ShowInLydie destinations={destinations} folderId={save.folderId} />}
            {save.link && (
              <LinkButton size="sm" variant="secondary" href={save.link} target="_blank">
                Open in Lydie
              </LinkButton>
            )}
            <Button size="sm" variant="secondary" onPress={() => window.close()}>
              Done
            </Button>
          </div>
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
      <SaveTo destinations={destinations} />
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
        <div role="alert" className="flex items-center justify-between gap-2 text-xs text-red-600">
          <p>{save.message}</p>
          {save.reconnect && (
            <Button size="sm" variant="secondary" onPress={() => void startConnect()}>
              Connect again
            </Button>
          )}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        {target && connections.length > 1 && (
          <Select
            aria-label="Save to"
            size="sm"
            className="mr-auto w-40"
            selectedKey={target.id}
            onSelectionChange={(key) => setTargetId(String(key))}
          >
            {connections.map((c) => (
              <SelectItem key={c.id} id={c.id}>
                {connectionLabel(c)}
              </SelectItem>
            ))}
          </Select>
        )}
        {save.kind === "saving" && save.copying && save.copying.total > 0 && (
          <p aria-live="polite" className="text-xs text-gray-500">
            Copying images {Math.min(save.copying.done + 1, save.copying.total)} of{" "}
            {save.copying.total}
          </p>
        )}
        <CopyAsMarkdown
          text={() => settledClipText(read.settled, type, shownTitle)}
          onError={(message) =>
            setSave((s) =>
              message
                ? { kind: "error", message, reconnect: false }
                : s.kind === "error"
                  ? { kind: "idle" }
                  : s,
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
