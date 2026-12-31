// Where a local window goes once the person has signed in. Signing in is mostly "take me to my
// notes": someone whose notes are in Lydie Cloud lands there. When pages were written or changed
// here meanwhile, they are asked, in those words, whether to move them along. Someone with nothing
// in the cloud yet is not asked anything: this browser's notes move there (a new account's first
// cloud workspace is what they wrote before signing in).
import { workspaceDetails } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import type { AccountApi, HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";

import { errorMessage } from "./format.ts";
import type { HandoffProps } from "./HandoffDialog.tsx";
import { readCloud, readCopied } from "./local-notice.ts";

// "Don't ask again" on the question below (per device).
export const NEVER_ASK_KEY = "bring.never";

export type AfterSignIn =
  // Reopen the window on this cloud workspace.
  | { kind: "open"; workspaceId: string }
  // Ask whether to move the `count` pages changed here to `cloud`; either answer ends there.
  | { kind: "ask"; cloud: HostedWorkspaceSummary; count: number }
  // Move this browser's workspace to the cloud without asking: into a new cloud workspace (null),
  // or into the person's own one that has nothing in it (a move that stopped after creating it).
  | { kind: "move"; into: HostedWorkspaceSummary | null }
  // Offer to put this workspace in the cloud, choosing where.
  | { kind: "handoff" }
  | { kind: "stay" };

export function afterSignIn(input: {
  // The caller asked for this workspace to go to the cloud (inviting people needs it there).
  then: "handoff" | null;
  // This window can put its workspace in the cloud (a local window, signed in).
  canHandoff: boolean;
  // The account's workspaces; null when they could not be listed.
  workspaces: readonly HostedWorkspaceSummary[] | null;
  // The cloud workspace this device opened last, or this workspace was copied to.
  remembered: string | null;
  // Pages here the cloud may lack; null when unknown (a folder).
  changed: number | null;
  // The person said not to ask about moving them.
  neverAsk: boolean;
  // A copy here is a move (this browser's workspace, not a folder).
  moves: boolean;
  // One of the person's cloud workspaces known to have no pages at all, if any.
  empty: string | null;
}): AfterSignIn {
  const { workspaces } = input;
  if (!input.canHandoff) return { kind: "stay" };
  if (!workspaces) return input.then === "handoff" ? { kind: "handoff" } : { kind: "stay" };
  // A new account: the first thing to put in the cloud is what is here.
  if (workspaces.length === 0)
    return input.moves ? { kind: "move", into: null } : { kind: "handoff" };
  const cloud = defaultCloud(workspaces, input.remembered);
  if (input.moves && cloud.id === input.empty && cloud.role !== "guest") {
    return { kind: "move", into: cloud };
  }
  // A folder: its files are the notes, and it has its own "Copy to cloud…".
  if (input.changed === null)
    return input.then === "handoff" ? { kind: "handoff" } : { kind: "stay" };
  if (input.changed === 0 || input.neverAsk) return { kind: "open", workspaceId: cloud.id };
  // Only someone who may write there can move pages into it.
  if (cloud.role === "guest") return { kind: "open", workspaceId: cloud.id };
  return { kind: "ask", cloud, count: input.changed };
}

// The cloud workspace a signed-in local window goes to: the one remembered, else one of the
// person's own.
function defaultCloud(
  workspaces: readonly HostedWorkspaceSummary[],
  remembered: string | null,
): HostedWorkspaceSummary {
  return (
    workspaces.find((w) => w.id === remembered) ??
    workspaces.find((w) => w.role !== "guest") ??
    workspaces[0]!
  );
}

export type ContinueOptions = {
  then: "handoff" | null;
  // The page the person was at, or came for: opened in the workspace the window goes to.
  at?: string | null;
  how: "sign-in" | "sign-up" | "start";
  // How long a question the device asks itself (pages changed here, the dry run) may take before
  // it is answered "unknown". Tests shorten it.
  waitMs?: number;
};

// What the device knows for `afterSignIn`, then doing what it says. `how: "start"` is a window
// opening signed in, on a device that never got to a cloud workspace: only a move is carried
// out (a sign-up whose move was interrupted, or whose page was closed first), nothing is asked.
// Never rejects and never stays silent: the sign-in dialog has closed by the time this runs, so
// a failure here is a toast with "Try again", not an error on a dialog nobody sees.
export function continueAfterSignIn(
  app: AppApi,
  api: AccountApi,
  options: ContinueOptions,
): Promise<void> {
  const again = () => void continueAfterSignIn(app, api, options);
  return decideAndDo(app, api, options).then(
    (outcome) => {
      if (outcome !== "unlisted") return;
      app.notify({
        kind: "error",
        title: "Signed in, but Lydie Cloud did not answer",
        description: "Your notes are still here. Try again to move them to Lydie Cloud.",
        action: { label: "Try again", onPress: again },
        duration: Infinity,
      });
    },
    (error: unknown) => {
      console.error("After signing in", error);
      app.notify({
        kind: "error",
        title: "Signed in, but setting up Lydie Cloud stopped",
        description: errorMessage(error),
        action: { label: "Try again", onPress: again },
        duration: Infinity,
      });
    },
  );
}

// `work`, or `fallback` when it fails or takes longer than `ms`.
function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const WAIT_MS = 8000;
// What a browser workspace starts as, should neither its row nor its record answer.
const DEFAULT_NAME = "My notes";

async function decideAndDo(
  app: AppApi,
  api: AccountApi,
  options: ContinueOptions,
): Promise<"done" | "unlisted"> {
  const wait = options.waitMs ?? WAIT_MS;
  const local = api.localWorkspaces().find((w) => w.current);
  const handoff = api.scope.kind === "local" ? api.handoff : null;
  const canHandoff = handoff !== null;
  const moves = local?.kind === "browser" && handoff?.discard !== undefined;
  const seen = readCloud(app);
  const copied = local ? readCopied(app, local.id) : null;
  const remembered = copied?.workspaceId ?? seen?.workspaceId ?? null;
  // An account made a moment ago has no cloud workspace: nothing to list or count first.
  const fresh = options.how === "sign-up";
  const [workspaces, changed] = !handoff
    ? [null, null]
    : fresh
      ? [[], null]
      : await Promise.all([
          // Once more on a failure: on a phone the first request after the page came back from
          // a sign-in is the one most likely to meet a flaky network.
          within(
            api.workspaces().catch(() => api.workspaces()),
            wait * 2,
            null,
          ),
          // Since a cloud workspace was last open on this device. A local database that does not
          // answer must not hold up the rest.
          handoff.changedSince ? within(handoff.changedSince(seen?.at ?? null), wait, null) : null,
        ]);
  // Signed in from a local window just now, and where to go is unknown: say so, instead of a
  // toast that says all is well. (A window starting offline just stays as it is.)
  if (handoff && workspaces === null && options.how !== "start" && options.then !== "handoff") {
    return "unlisted";
  }
  // A device that never got to a cloud workspace, and an account whose own one is empty: a move
  // that created it and stopped there. The dry run says how many pages it has.
  let empty: string | null = null;
  const own = workspaces?.length ? defaultCloud(workspaces, remembered) : null;
  if (handoff && moves && remembered === null && own && own.role !== "guest") {
    const planned = await within(
      handoff.plan({ workspaceId: own.id, workspaceName: own.name }),
      wait,
      null,
    );
    if (planned?.summary.targetDocuments === 0) empty = own.id;
  }
  const next = afterSignIn({
    then: options.then,
    canHandoff,
    workspaces,
    remembered,
    changed,
    neverAsk: app.storage.get<boolean>(NEVER_ASK_KEY) === true,
    moves,
    empty,
  });
  if (next.kind === "move") {
    // The new cloud workspace takes this one's name as it is now.
    const here = next.into ? null : await within(workspaceDetails(app.backend), wait, null);
    app.overlays.open("account.handoff", {
      move: next.into
        ? { workspaceId: next.into.id, workspaceName: next.into.name }
        : { workspaceId: null, workspaceName: here?.name || local?.name || DEFAULT_NAME },
      ...(options.at ? { at: options.at } : {}),
    } satisfies HandoffProps);
  } else if (options.how === "start") {
    // Nothing to carry out: the window stays as it opened.
  } else if (next.kind === "open") {
    await api.openScope({ kind: "hosted", workspaceId: next.workspaceId }, options.at);
  } else if (next.kind === "ask") {
    app.overlays.open("account.handoff", {
      ask: { workspaceId: next.cloud.id, workspaceName: next.cloud.name, count: next.count },
      ...(options.at ? { at: options.at } : {}),
    } satisfies HandoffProps);
  } else if (next.kind === "handoff") {
    app.overlays.open("account.handoff");
  } else {
    app.notify({ title: options.how === "sign-up" ? "Account created" : "Signed in" });
  }
  return "done";
}
