// The toolbar popup: what the page will be saved as (type, title, properties, the start of the
// body), where it goes, and a button that adds it to that inbox. With nowhere to save yet, the same
// preview with Copy as Markdown as its action, and the two ways to get somewhere to save. The
// service worker does the saving, so a popup opened later on the same page shows how it went.
import { cutText } from "@lydie/contract";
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
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

import { takeConnectFailure } from "../auth/connect-result.ts";
import { buildClip, TYPE_LABELS, typesFor } from "../clip/build.ts";
import { sessionStore } from "../connections.ts";
import type { Saved } from "../save.ts";
import type { Landing, Taker } from "../takers.ts";
import { landingOf } from "../takers.ts";
import { AlphaBadge } from "./AlphaBadge.tsx";
import { ClipBoundary } from "./ClipBoundary.tsx";
import { settledClipText, useCopyAction } from "./copy-action.ts";
import { CopyButton } from "./CopyButton.tsx";
import type { SaveState } from "./save-job.ts";
import { DOWNLOAD, folderNote, SaveTo } from "./SaveTo.tsx";
import { useSettledPage } from "./settled-page.ts";
import { activeTab, bookmarkOf, readTab } from "./tab.ts";
import type { OpenTab, PageRead, TabRead } from "./tab.ts";
import { useDestinations } from "./use-destinations.ts";
import type { Destinations } from "./use-destinations.ts";
import { useTabSave } from "./use-save.ts";
import type { TabSave } from "./use-save.ts";
import { useTakers } from "./use-takers.ts";

type Problem = { message: string; reconnect?: { apiUrl: string } };

// How much of the body the preview shows.
const PREVIEW_CHARS = 1200;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Popup() {
  // undefined: not known yet. null: one of the browser's own pages.
  const [tab, setTab] = useState<OpenTab | null | undefined>(undefined);
  const [read, setRead] = useState<TabRead | null>(null);
  const [signInFailure, setSignInFailure] = useState<string | null | undefined>(undefined);
  const destinations = useDestinations();
  const takers = useTakers(destinations.selected);
  const save = useTabSave(tab);

  useEffect(() => {
    void chrome.action.setBadgeText({ text: "" });
    void takeConnectFailure("popup", sessionStore)
      .catch(() => null)
      .then(setSignInFailure);
    void activeTab()
      .catch(() => null)
      .then(async (found) => {
        setTab(found);
        setRead(found ? await readTab(found) : { kind: "unsupported" });
      });
  }, []);

  const { record } = save;
  if (record?.state.kind === "saved") {
    return (
      <SavedView
        saved={record.state.saved}
        title={record.title}
        destinations={destinations}
        onAgain={() => save.clear()}
      />
    );
  }
  if (record?.state.kind === "saving" && !save.startedHere) {
    return (
      <LoadingState
        className="py-10"
        label={progressText(record.state) ?? `Saving “${record.title}”`}
      />
    );
  }
  if (
    destinations.loading ||
    read === null ||
    signInFailure === undefined ||
    (tab && record === undefined)
  ) {
    return <LoadingState label="Reading the page" />;
  }
  if (read.kind === "unsupported") {
    return destinations.selected && !signInFailure ? (
      <EmptyState
        title="This page can’t be clipped"
        description="The browser keeps its own pages and the extension store closed to extensions."
      />
    ) : (
      <NothingToSaveTo destinations={destinations} failure={signInFailure} />
    );
  }
  const form = (page: PageRead) => (
    <ClipForm
      read={page}
      destinations={destinations}
      takers={takers}
      save={save}
      initialProblem={signInFailure ? { message: signInFailure } : null}
    />
  );
  const link = <UnreadablePage url={read.tab.url} />;
  return (
    <ClipBoundary
      key="page"
      fallback={
        <UnreadablePage url={read.tab.url}>
          <ClipBoundary fallback={link}>{form(bookmarkOf(read.tab))}</ClipBoundary>
        </UnreadablePage>
      }
    >
      {form(read)}
    </ClipBoundary>
  );
}

function progressText(state: SaveState): string | null {
  if (state.kind !== "saving" || !state.copying?.total) return null;
  const { done, total } = state.copying;
  return `Copying images ${Math.min(done + 1, total)} of ${total}`;
}

// Building the clip failed. `children`: the page as a bookmark, for "Clip as a bookmark".
function UnreadablePage({ url, children }: { url: string; children?: ReactNode }) {
  const [bookmark, setBookmark] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  if (bookmark) return children;
  return (
    <EmptyState
      title="Couldn’t read this page"
      description={copied ?? "Something on it stopped the clipper."}
      action={
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onPress={() =>
              void navigator.clipboard.writeText(url).then(
                () => setCopied("Link copied."),
                () => setCopied("Couldn’t copy to the clipboard. Try again."),
              )
            }
          >
            Copy link
          </Button>
          {children && (
            <Button size="sm" variant="secondary" onPress={() => setBookmark(true)}>
              Clip as a bookmark
            </Button>
          )}
        </div>
      }
    />
  );
}

// A page the clipper can't read, and nowhere to save yet: the two ways to set it up.
function NothingToSaveTo({
  destinations,
  failure,
}: {
  destinations: Destinations;
  failure: string | null;
}) {
  const [error, setError] = useState<string | null>(failure);
  return (
    <EmptyState
      title="Save pages to Lydie"
      description={
        error ? (
          <span role="alert" className="text-red-600">
            {error}
          </span>
        ) : (
          "Sign in to save to a cloud workspace, or use the Lydie app to save to its folders."
        )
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
  takers,
  save,
  initialProblem,
}: {
  read: PageRead;
  destinations: Destinations;
  takers: Taker[] | null;
  save: TabSave;
  initialProblem: Problem | null;
}) {
  const target = destinations.selected;
  const { page, pending: reading } = useSettledPage(read.page, read.settled);
  const types = typesFor(page);
  // After a save that failed with the popup closed: as it was when it was sent.
  const [sent] = useState(save.record ?? null);
  const [type, setType] = useState<CaptureType>(
    sent && types.includes(sent.type) ? sent.type : (types[0] ?? "bookmark"),
  );
  // null: the type's own title (a recipe's name, the page's title).
  const [title, setTitle] = useState<string | null>(sent?.title ?? null);
  const [useInbox, setUseInbox] = useState(sent?.useInbox ?? false);
  const [localProblem, setProblem] = useState<Problem | null>(initialProblem);
  const state = save.record?.state;
  const saving = state?.kind === "saving";
  const progress = state ? progressText(state) : null;
  const problem = localProblem ?? (state?.kind === "failed" ? state : null);
  const clip = buildClip(page, type, htmlToMarkdown);
  const shownTitle = title ?? clip.title;
  const { status: copyStatus, copy } = useCopyAction(
    () => settledClipText(read.settled, type, shownTitle),
    (message) => setProblem(message ? { message } : null),
  );
  const landing = landingOf(takers, type, useInbox);
  const entries = Object.entries(clip.properties);
  const verb = target ? "saved" : "copied";
  const notice = read.unread
    ? `The page couldn’t be read, so it’s ${verb} as a link.`
    : clip.partial
      ? `Only part of this article is on the page. Sign in to the site to ${target ? "save" : "copy"} all of it.`
      : null;
  const thumbnail = type === "post" ? page.post?.images[0]?.src : undefined;

  const submit = () => {
    if (!target || saving) return;
    setProblem(null);
    save.start({
      destination:
        target.kind === "cloud"
          ? { kind: "cloud", id: target.id, ...(landing && useInbox ? { useInbox } : {}) }
          : { kind: "folder", folder: target.folder },
      clip: { ...clip, title: shownTitle },
      ...(reading && type === "video" ? { awaitsTranscript: page } : {}),
    });
  };

  const reconnect = (apiUrl: string) =>
    void destinations
      // With one workspace the server's remembered consent is the right answer; with more it
      // could be another one's.
      .connect({ apiUrl, another: destinations.list.filter((d) => d.kind === "cloud").length > 1 })
      .then((message) => {
        if (message) setProblem({ message, reconnect: { apiUrl } });
      });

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
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-medium text-gray-900">
            {target ? "Save this page" : "Copy this page"}
          </h1>
          <AlphaBadge />
        </div>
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
          onError={(message) => setProblem(message ? { message } : null)}
        >
          {landing && (
            <LandingLine
              landing={landing}
              isDisabled={saving}
              onSwitch={() => setUseInbox(!useInbox)}
            />
          )}
        </SaveTo>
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
              : page.video.transcriptFailed
                ? "The transcript couldn’t be read."
                : "This video has no transcript."}
        </output>
      )}
      <section
        aria-label="Preview"
        className="max-h-56 overflow-y-auto rounded-lg bg-gray-950/4 p-2 font-mono text-[0.6875rem] leading-relaxed whitespace-pre-wrap text-gray-700"
      >
        {clip.markdown.length > PREVIEW_CHARS
          ? `${cutText(clip.markdown, PREVIEW_CHARS)}…`
          : clip.markdown}
      </section>
      {problem && (
        <div role="alert" className="flex items-center justify-between gap-2 text-xs text-red-600">
          <p>{problem.message}</p>
          {problem.reconnect && (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => reconnect(problem.reconnect!.apiUrl)}
            >
              Connect again
            </Button>
          )}
        </div>
      )}
      {target ? (
        <div className="flex items-center justify-end gap-2">
          {progress ? (
            <p aria-live="polite" className="px-2 text-xs whitespace-nowrap text-gray-500">
              {progress}
            </p>
          ) : (
            <CopyButton status={copyStatus} onPress={copy} />
          )}
          <Button type="submit" size="sm" isPending={saving}>
            <span className="max-w-32 truncate">{landing?.save ?? "Save to inbox"}</span>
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
              onError={(message) => setProblem(message ? { message } : null)}
            />
          </div>
        </>
      )}
    </form>
  );
}

function LandingLine({
  landing,
  isDisabled,
  onSwitch,
}: {
  landing: Landing;
  isDisabled: boolean;
  onSwitch: () => void;
}) {
  return (
    <div className="flex items-center gap-1 text-xs text-gray-500">
      <output className="min-w-0 truncate">{landing.text}</output>
      <Button size="xs" variant="ghost" isDisabled={isDisabled} onPress={onSwitch}>
        <span className="max-w-40 truncate">{landing.action}</span>
      </Button>
    </div>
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
  const note = folderNote(native, null);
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
      {note && <p className="text-xs text-gray-500">{note}</p>}
    </div>
  );
}

function SavedView({
  saved,
  title,
  destinations,
  onAgain,
}: {
  saved: Saved;
  title: string;
  destinations: Destinations;
  onAgain: () => void;
}) {
  const { folderId, link } = saved;
  const [error, setError] = useState<string | null>(null);
  return (
    <EmptyState
      icon={<CheckRegular aria-hidden className="size-5 text-green-600" />}
      title={`Saved to ${saved.where}`}
      description={
        error ? (
          <span role="alert" className="text-red-600">
            {error}
          </span>
        ) : (
          title
        )
      }
      action={
        <div className="flex items-center gap-2">
          {folderId ? (
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                setError(null);
                void destinations.show(folderId).then(
                  () => window.close(),
                  (reason: unknown) => setError(errorText(reason)),
                );
              }}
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
          <Button size="sm" variant="ghost" onPress={onAgain}>
            Clip again
          </Button>
          <Button size="sm" variant="secondary" autoFocus onPress={() => window.close()}>
            Done
          </Button>
        </div>
      }
    />
  );
}
