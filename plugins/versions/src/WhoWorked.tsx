// Who worked on this page, at its top right: a few faces (people and agents alike) that open the
// list of everyone, what they did and when. Agents write through MCP, the API and the CLI as much
// as people do in the editor, so a page says which did, and for whom.
import { activityPathFor, useApp, useQuery, useQuerySelect, useWorkspace } from "@lydie/plugin-api";
import type { Activity, AppApi, DocumentSlotProps } from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import {
  AriaDialog,
  Avatar,
  BotAvatar,
  Button,
  DialogTrigger,
  focusRingInsetClass,
  formatTimelineTime,
  HistoryAnticlockwiseRegular,
  LeftRegular,
  LydieAvatar,
  Popover,
  RightRegular,
} from "@lydie/plugin-api/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  aboutOf,
  contributorsOf,
  LOCAL_USER_ID,
  othersWorkedOn,
  whoIs,
  workedOnLabel,
  workOf,
  writingUntil,
} from "./contributors.ts";
import type { About, Contributor, People, Who } from "./contributors.ts";

// After an edit, the list is read again once changes pause for this long, not on every save.
export const RELOAD_DELAY_MS = 2000;
// Activity rows are coalesced (per person, session and kind of change), so a page rarely has
// more than one page of them; a very busy one is read this far back.
const MAX_PAGES = 5;
// Faces on the button; the rest are a count.
const FACES = 3;

// The page's activity, where the workspace keeps it: a synced window asks the hosted API (its
// replica only has what this device wrote), as the activity log does; other windows their runtime.
export async function readActivity(
  app: AppApi,
  query: { workspaceId: string; targetId: string },
): Promise<Activity[]> {
  const account = app.services?.account;
  const remote = app.workspace.mode === "synced" ? account?.callContract?.bind(account) : undefined;
  const items: Activity[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const input = { ...query, limit: 100, ...(cursor ? { cursor } : {}) };
    const result = remote
      ? await remote("activity.list", input)
      : await app.backend.execute("activity.list", input);
    items.push(...result.items);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

type Loaded = { docId: string; items: Activity[]; at: number };

// `me`: read again when it changes, so signing in fills a list read while signed out.
function useContributors(
  docId: string,
  me: string | null,
): { contributors: Contributor[]; at: number } | null {
  const app = useApp();
  const { workspaceId } = useWorkspace();
  // Every save moves `updatedAt`, so the list follows the page.
  const updatedAt = useQuerySelect(
    "doc.get",
    { id: docId },
    (s) => s.data[0]?.document.updatedAt ?? null,
  );
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const shown = useRef<string | null>(null);
  // A synced window whose session ended cannot ask the server: keep what was read until the
  // person signs in again, which reads it afresh.
  const { state } = useAccount();
  const paused = app.workspace.mode === "synced" && state.status !== "signed-in";
  useEffect(() => {
    if (paused) return;
    let live = true;
    const load = () =>
      readActivity(app, { workspaceId, targetId: docId })
        .then((items) => live && setLoaded({ docId, items, at: Date.now() }))
        // Not kept here (an older core): the button stays away.
        .catch(() => live && setLoaded({ docId, items: [], at: Date.now() }));
    // A page just opened at once; the same page after an edit, once the edits pause.
    const timer = setTimeout(load, shown.current === docId ? RELOAD_DELAY_MS : 0);
    shown.current = docId;
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [app, workspaceId, docId, updatedAt, me, paused]);
  const contributors = useMemo(
    () => (loaded?.docId === docId ? contributorsOf(loaded.items) : null),
    [loaded, docId],
  );
  return contributors && loaded ? { contributors, at: loaded.at } : null;
}

export function usePeople(): People {
  const { workspaceId } = useWorkspace();
  const { data } = useQuery("workspace.members", { workspaceId });
  return useMemo(
    () =>
      new Map(
        data.map((m) => [
          m.userId,
          { name: m.userName, email: m.userEmail, image: m.userImage, role: m.role },
        ]),
      ),
    [data],
  );
}

export function useMe(): string | null {
  const app = useApp();
  const { state } = useAccount();
  if (app.workspace.mode !== "synced") return LOCAL_USER_ID;
  return state.status === "signed-out" ? null : state.user.id;
}

// Whether the newest contributor, an agent, is still writing: true until two minutes after its
// last change, then the component draws again without the pen.
function useWriting(contributors: readonly Contributor[], loadedAt: number): boolean {
  const until = writingUntil(contributors);
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (until === null) return;
    const timer = setTimeout(() => setOver(until), Math.max(0, until - Date.now()));
    return () => clearTimeout(timer);
  }, [until]);
  return until !== null && until > loadedAt && over !== until;
}

export function WhoWorkedButton({ docId }: DocumentSlotProps) {
  const app = useApp();
  const me = useMe();
  const loaded = useContributors(docId, me);
  const people = usePeople();
  const writing = useWriting(loaded?.contributors ?? [], loaded?.at ?? 0);
  if (!loaded || !othersWorkedOn(loaded.contributors, me)) return null;
  return (
    <WhoWorked
      contributors={loaded.contributors}
      people={people}
      me={me}
      writing={writing}
      onVersions={() => app.panels.show("versions")}
      onActivity={(refs) =>
        app.overlays.open("settings", {
          page: "activity",
          path: refs ? activityPathFor(refs) : null,
        })
      }
    />
  );
}

type ViewProps = {
  contributors: readonly Contributor[];
  people: People;
  me: string | null;
  // The newest contributor, an agent, changed the page moments ago.
  writing: boolean;
  onVersions: (() => void) | null;
  // Settings → Activity; with `refs`, filtered to them.
  onActivity: ((refs?: readonly string[]) => void) | null;
};

export function WhoWorked({
  contributors,
  people,
  me,
  writing,
  onVersions,
  onActivity,
}: ViewProps) {
  const who = contributors.map((c) => whoIs(c.actor, people, me));
  const faces = who.slice(0, FACES);
  const more = who.length - faces.length;
  return (
    <DialogTrigger>
      <Button
        size="xs"
        variant="ghost"
        aria-label={workedOnLabel(who.map((w) => w.name))}
        tooltip="Who worked on this"
        className="gap-1.5 pr-1 pl-0.5 text-gray-500"
        data-testid="who-worked"
      >
        <span className="flex items-center -space-x-1">
          {faces.map((w, i) => (
            <Face key={contributors[i]!.key} who={w} size={18} writing={writing && i === 0} pile />
          ))}
          {more > 0 && (
            <span className="relative flex size-[18px] items-center justify-center rounded-full bg-gray-100 text-[10px] font-medium text-gray-600 ring-2 ring-surface">
              +{more}
            </span>
          )}
        </span>
        <HistoryAnticlockwiseRegular />
      </Button>
      <Popover placement="bottom end" className="w-80">
        <AriaDialog aria-label="Who worked on this" className="outline-none">
          {({ close }) => (
            <WhoPanel
              contributors={contributors}
              people={people}
              me={me}
              writing={writing}
              onVersions={after(close, onVersions)}
              onActivity={after(close, onActivity)}
            />
          )}
        </AriaDialog>
      </Popover>
    </DialogTrigger>
  );
}

// Closes the popover, then does what the button says.
const after = <A extends unknown[]>(close: () => void, action: ((...args: A) => void) | null) =>
  action &&
  ((...args: A) => {
    close();
    action(...args);
  });

const activityOf = (name: string) =>
  name === "You" ? "All your activity" : `All activity by ${name}`;

// The list, or with `initialOpen` (a contributor's key) one of them in detail: what they are
// and what they did here. A row opens its detail; Back returns to the row.
export function WhoPanel({
  contributors,
  people,
  me,
  writing,
  onVersions,
  onActivity,
  initialOpen = null,
}: {
  contributors: readonly Contributor[];
  people: People;
  me: string | null;
  writing: boolean;
  onVersions: (() => void) | null;
  onActivity: ((refs?: readonly string[]) => void) | null;
  initialOpen?: string | null;
}) {
  const [open, setOpen] = useState<string | null>(initialOpen);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const back = useRef<string | null>(null);
  useEffect(() => {
    if (open !== null || back.current === null) return;
    rows.current.get(back.current)?.focus();
    back.current = null;
  }, [open]);

  const index = open === null ? -1 : contributors.findIndex((c) => c.key === open);
  const shown = contributors[index];
  return (
    <div className="flex flex-col text-sm" data-testid="who-worked-panel">
      {shown ? (
        <WhoDetail
          contributor={shown}
          who={whoIs(shown.actor, people, me)}
          about={aboutOf(shown, people, me)}
          writing={writing && index === 0}
          onBack={() => {
            back.current = shown.key;
            setOpen(null);
          }}
        />
      ) : (
        <>
          <h2 className="px-3 pt-3 pb-1 text-xs font-medium text-gray-500">Who worked on this</h2>
          <ul className="flex max-h-80 flex-col overflow-y-auto px-1.5 pb-1.5">
            {contributors.map((c, i) => {
              const w = whoIs(c.actor, people, me);
              const now = writing && i === 0;
              return (
                <li key={c.key}>
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) rows.current.set(c.key, el);
                      else rows.current.delete(c.key);
                    }}
                    onClick={() => setOpen(c.key)}
                    className={`group flex w-full items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left hover:bg-gray-950/5 ${focusRingInsetClass}`}
                  >
                    <Face who={w} size={28} writing={now} />
                    <span className="flex min-w-0 grow flex-col">
                      <span className="truncate font-medium text-gray-900">
                        {w.name}
                        {w.forName && (
                          <span className="font-normal text-gray-500"> for {w.forName}</span>
                        )}
                      </span>
                      <span className="truncate text-xs text-gray-500">
                        {now ? "Writing now" : workOf(c.types)}
                      </span>
                    </span>
                    <time dateTime={c.lastAt} className="shrink-0 text-xs text-gray-400">
                      {formatTimelineTime(c.lastAt, "relative")}
                    </time>
                    <RightRegular
                      aria-hidden
                      className="-ml-1 size-3.5 shrink-0 text-gray-400 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {shown
        ? onActivity && (
            <div className="flex border-t border-gray-950/6 p-1.5">
              <Button
                variant="ghost"
                size="sm"
                className="min-w-0"
                onPress={() => onActivity(shown.refs)}
              >
                <HistoryAnticlockwiseRegular data-icon="inline-start" />
                <span className="truncate">{activityOf(whoIs(shown.actor, people, me).name)}</span>
              </Button>
            </div>
          )
        : (onVersions || onActivity) && (
            <div className="flex gap-1 border-t border-gray-950/6 p-1.5">
              {onVersions && (
                <Button variant="ghost" size="sm" onPress={onVersions}>
                  <HistoryAnticlockwiseRegular data-icon="inline-start" />
                  Version history
                </Button>
              )}
              {onActivity && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-gray-500"
                  onPress={() => onActivity()}
                >
                  All activity
                </Button>
              )}
            </div>
          )}
    </div>
  );
}

function WhoDetail({
  contributor,
  who,
  about,
  writing,
  onBack,
}: {
  contributor: Contributor;
  who: Who;
  about: About;
  writing: boolean;
  onBack: () => void;
}) {
  return (
    <div data-testid="who-worked-detail">
      <div className="px-1.5 pt-1.5">
        <Button variant="ghost" size="xs" className="text-gray-500" onPress={onBack} autoFocus>
          <LeftRegular data-icon="inline-start" />
          Who worked on this
        </Button>
      </div>
      <div className="flex items-start gap-3 px-3 pt-2 pb-3">
        <Face who={who} size={40} writing={writing} />
        <div className="flex min-w-0 grow flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            <h2 className="truncate font-medium text-gray-900">{who.name}</h2>
            <span className="shrink-0 rounded-full bg-gray-950/6 px-1.5 py-px text-[11px] font-medium text-gray-600">
              {about.kind}
            </span>
          </span>
          {about.lines.map((line) => (
            <span key={line} className="truncate text-xs text-gray-500">
              {line}
            </span>
          ))}
        </div>
      </div>
      <section aria-label="On this page" className="border-t border-gray-950/6 px-3 pt-2.5 pb-2">
        <h3 className="pb-1 text-xs font-medium text-gray-500">On this page</h3>
        <ul className="flex flex-col">
          {writing && (
            <li className="flex items-center py-1 text-green-700">
              <span className="grow">Writing now</span>
            </li>
          )}
          {contributor.work.map((w) => (
            <li key={w.label} className="flex items-center gap-3 py-1">
              <span className="min-w-0 grow truncate text-gray-900">{w.label}</span>
              <time dateTime={w.lastAt} className="shrink-0 text-xs text-gray-400">
                {formatTimelineTime(w.lastAt, "relative")}
              </time>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// `pile`: in the button, where agents go without the person they worked for (the badges would
// crowd the faces) and a ring of the page lifts each face off the one under it.
function Face({
  who,
  size,
  writing,
  pile,
}: {
  who: Who;
  size: number;
  writing: boolean;
  pile?: boolean;
}) {
  const { avatar } = who;
  let face: ReactNode;
  if (avatar.kind === "person")
    face = <Avatar seed={avatar.seed} image={avatar.image} size={size} />;
  else if (avatar.kind === "agent") {
    face = (
      <BotAvatar
        seed={avatar.seed}
        mark={avatar.mark}
        behalf={pile ? null : avatar.behalf}
        size={size}
      />
    );
  } else face = <LydieAvatar size={size} />;
  return (
    <span
      className={`relative flex shrink-0 rounded-full ${
        pile ? "bg-surface ring-2 ring-surface outline-1 -outline-offset-1 outline-gray-950/8" : ""
      }`}
      data-writing={writing || undefined}
    >
      {face}
      {writing && <Pen size={size} />}
    </span>
  );
}

// An agent writing right now: a pen circling its face, as presence does for people.
function Pen({ size }: { size: number }) {
  const outer = size + 6;
  return (
    <svg
      viewBox="0 0 100 100"
      aria-hidden
      width={outer}
      height={outer}
      // Inline, so the button's rule for its icons leaves it the size of the face.
      style={{ width: outer, height: outer }}
      className="pointer-events-none absolute -top-[3px] -left-[3px] animate-[spin_2.4s_linear_infinite] text-green-600 motion-reduce:animate-none"
    >
      <circle
        cx={50}
        cy={50}
        r={47}
        fill="none"
        stroke="currentColor"
        strokeWidth={5}
        strokeLinecap="round"
        strokeDasharray="30 18"
      />
    </svg>
  );
}
