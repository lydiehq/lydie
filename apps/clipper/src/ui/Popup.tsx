// The toolbar popup: what the page will be saved as (type, title, properties, the start of the
// body), where it goes, and a button that adds it to that inbox. With nowhere to save yet, the same
// preview with Copy as Markdown as its action, and the two ways to get somewhere to save.
import type { CaptureType } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";
import {
  Button,
  CheckRegular,
  EmptyState,
  InformationRegular,
  LinkButton,
  LoadingState,
  Select,
  SelectItem,
  TextField,
} from "@lydie/ui";
import { useEffect, useState } from "react";

import { ConnectError } from "../auth/oauth.ts";
import { buildClip, TYPE_LABELS, typesFor } from "../clip/build.ts";
import { CaptureError } from "../connection.ts";
import { ON_THIS_COMPUTER } from "../destinations.ts";
import { sha256 } from "../images.ts";
import { saveTo } from "../save.ts";
import type { Saved } from "../save.ts";
import { settledClipText, useCopyAction } from "./copy-action.ts";
import { CopyButton } from "./CopyButton.tsx";
import { imageFetcher } from "./image-fetch.ts";
import { folderNote, SaveTo } from "./SaveTo.tsx";
import { useSettledPage } from "./settled-page.ts";
import { readActiveTab } from "./tab.ts";
import type { TabRead } from "./tab.ts";
import { useDestinations } from "./use-destinations.ts";
import type { Destinations } from "./use-destinations.ts";

type Save =
  | { kind: "idle" }
  | { kind: "saving"; copying?: { done: number; total: number } }
  | { kind: "saved"; saved: Saved };

type Problem = { message: string; reconnect: boolean };

// How much of the body the preview shows.
const PREVIEW_CHARS = 1200;

const DOWNLOAD = "https://lydie.co/download";

export function Popup() {
  const [read, setRead] = useState<TabRead | null>(null);
  const destinations = useDestinations();

  useEffect(() => {
    void readActiveTab().then(setRead);
  }, []);

  if (destinations.loading || read === null) return <LoadingState label="Reading the page" />;
  if (read.kind === "unsupported") {
    return destinations.selected ? (
      <EmptyState
        title="This page can’t be clipped"
        description="The browser keeps its own pages and the extension store closed to extensions."
      />
    ) : (
      <NothingToSaveTo destinations={destinations} />
    );
  }
  return <ClipForm read={read} destinations={destinations} />;
}

// A page the clipper can't read, and nowhere to save yet: the two ways to set it up.
function NothingToSaveTo({ destinations }: { destinations: Destinations }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <EmptyState
      title="Save pages to Lydie"
      description={
        error ??
        "Sign in to save to a cloud workspace, or use the Lydie app to save to its folders."
      }
      action={
        <div className="flex flex-col items-center gap-2">
          <GetDestination destinations={destinations} onError={setError} />
          <Button size="sm" variant="ghost" onPress={() => void chrome.runtime.openOptionsPage()}>
            Other ways to connect
          </Button>
        </div>
      }
    />
  );
}

function ClipForm({
  read,
  destinations,
}: {
  read: Extract<TabRead, { kind: "page" }>;
  destinations: Destinations;
}) {
  const target = destinations.selected;
  const { page, pending: reading } = useSettledPage(read.page, read.settled);
  const types = typesFor(page);
  const [type, setType] = useState<CaptureType>(types[0] ?? "bookmark");
  // null: the type's own title (a recipe's name, the page's title).
  const [title, setTitle] = useState<string | null>(null);
  const [save, setSave] = useState<Save>({ kind: "idle" });
  const [problem, setProblem] = useState<Problem | null>(null);
  const clip = buildClip(page, type, htmlToMarkdown);
  const shownTitle = title ?? clip.title;
  const { status: copyStatus, copy } = useCopyAction(
    () => settledClipText(read.settled, type, shownTitle),
    (message) => setProblem(message ? { message, reconnect: false } : null),
  );
  const entries = Object.entries(clip.properties);
  const verb = target ? "saved" : "copied";
  const notice = read.unread
    ? `The page couldn’t be read, so it’s ${verb} as a link.`
    : clip.partial
      ? `Only part of this article is on the page. Sign in to the site to ${target ? "save" : "copy"} all of it.`
      : null;
  const thumbnail = type === "post" ? page.post?.images[0]?.src : undefined;

  const submit = () => {
    if (!target || save.kind === "saving" || save.kind === "saved") return;
    setSave({ kind: "saving" });
    setProblem(null);
    // A video saved while its transcript is on the way waits for it. Images are copied to where
    // the clip goes first.
    void read.settled
      .then((latest) => buildClip(latest, type, htmlToMarkdown))
      .then((ready) =>
        saveTo(
          target,
          { ...ready, title: shownTitle },
          {
            fetchImage: imageFetcher(read.tabId),
            hash: sha256,
            onProgress: (done, total) => setSave({ kind: "saving", copying: { done, total } }),
          },
        ),
      )
      .then(
        (saved) => setSave({ kind: "saved", saved }),
        (error: unknown) => {
          setSave({ kind: "idle" });
          setProblem({
            message: error instanceof Error ? error.message : String(error),
            reconnect:
              (error instanceof ConnectError && error.reason === "revoked") ||
              (error instanceof CaptureError && error.reconnect),
          });
        },
      );
  };

  if (save.kind === "saved") {
    return <SavedView saved={save.saved} title={shownTitle} destinations={destinations} />;
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Mod+Enter in any field saves (or copies)
    <form
      className="flex flex-col gap-3 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (target) submit();
        else copy();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
        if (target) submit();
        else copy();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-sm font-medium text-gray-900">
          {target ? "Save this page" : "Copy this page"}
        </h1>
        <Select
          aria-label={target ? "Save as" : "Copy as"}
          size="sm"
          // The field's own minimum width.
          className="w-[150px]"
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
      {target && (
        <SaveTo
          destinations={destinations}
          onError={(message) => setProblem(message ? { message, reconnect: false } : null)}
        />
      )}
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
      {problem && (
        <div role="alert" className="flex items-center justify-between gap-2 text-xs text-red-600">
          <p>{problem.message}</p>
          {problem.reconnect && (
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                void destinations
                  .connect()
                  .then((message) => message && setProblem({ message, reconnect: true }))
              }
            >
              Connect again
            </Button>
          )}
        </div>
      )}
      {target ? (
        <div className="flex items-center justify-end gap-2">
          {save.kind === "saving" && save.copying && save.copying.total > 0 ? (
            <p aria-live="polite" className="px-2 text-xs whitespace-nowrap text-gray-500">
              Copying images {Math.min(save.copying.done + 1, save.copying.total)} of{" "}
              {save.copying.total}
            </p>
          ) : (
            <CopyButton status={copyStatus} onPress={copy} />
          )}
          <Button type="submit" size="sm" isPending={save.kind === "saving"}>
            Save to inbox
          </Button>
        </div>
      ) : (
        <>
          <div className="flex justify-end">
            <CopyButton status={copyStatus} onPress={copy} variant="primary" />
          </div>
          <div className="flex flex-col gap-2 border-t border-gray-950/6 pt-3">
            <p className="text-xs text-gray-500">To save pages instead:</p>
            <GetDestination
              destinations={destinations}
              onError={(message) => setProblem(message ? { message, reconnect: false } : null)}
            />
          </div>
        </>
      )}
    </form>
  );
}

// Sign in for a cloud workspace, or let the clipper talk to the desktop app for its folders.
function GetDestination({
  destinations,
  onError,
}: {
  destinations: Destinations;
  onError: (message: string | null) => void;
}) {
  const [signingIn, setSigningIn] = useState(false);
  const { native } = destinations;
  const note =
    native?.kind === "ready" && native.folders.length === 0
      ? "Open a folder in Lydie, then try again."
      : folderNote(native, null);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          isPending={signingIn}
          onPress={() => {
            setSigningIn(true);
            onError(null);
            void destinations.connect().then((message) => {
              setSigningIn(false);
              onError(message);
            });
          }}
        >
          Sign in to Lydie
        </Button>
        {native?.kind === "no-app" ? (
          <LinkButton size="sm" variant="secondary" href={DOWNLOAD} target="_blank">
            Get the Lydie app
          </LinkButton>
        ) : (
          <Button size="sm" variant="secondary" onPress={() => void destinations.allowFolders()}>
            Use with the Lydie app
          </Button>
        )}
      </div>
      {native?.kind === "no-app" && (
        <p className="text-xs text-gray-500">Lydie isn’t installed {ON_THIS_COMPUTER}.</p>
      )}
      {note && <p className="text-xs text-gray-500">{note}</p>}
    </div>
  );
}

function SavedView({
  saved,
  title,
  destinations,
}: {
  saved: Saved;
  title: string;
  destinations: Destinations;
}) {
  const { folderId, link } = saved;
  return (
    <EmptyState
      icon={<CheckRegular aria-hidden className="size-5 text-green-600" />}
      title={`Saved to ${saved.where}`}
      description={title}
      action={
        <div className="flex items-center gap-2">
          {folderId ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => void destinations.show(folderId).then(() => window.close())}
            >
              Open in Lydie
            </Button>
          ) : (
            link && (
              <LinkButton size="sm" variant="secondary" href={link} target="_blank">
                Open in Lydie
              </LinkButton>
            )
          )}
          <Button size="sm" variant="secondary" autoFocus onPress={() => window.close()}>
            Done
          </Button>
        </div>
      }
    />
  );
}
