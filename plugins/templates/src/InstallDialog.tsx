// "Open in Lydie" for a template (`/template/<slug>`): what it adds, where, and Add.
import {
  loadFindCandidates,
  PagePicker,
  templateSummary,
  useApp,
  useQuery,
  useWorkspaceName,
} from "@lydie/plugin-api";
import type { FindCandidate, TemplateSummary } from "@lydie/plugin-api";
import { spaceName, teamspacesShown, useAccount } from "@lydie/plugin-api/hosted";
import type { HostedWorkspaceSummary, LocalWorkspaceSummary } from "@lydie/plugin-api/hosted";
import type { TemplateBundle } from "@lydie/plugin-api/templates";
import { Button, Dialog, Heading, Modal, Select, SelectItem } from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { errorText, installTemplate, loadBundle } from "./install.ts";
import type { Place } from "./install.ts";
import { clearPending, writePending } from "./pending.ts";

export type InstallProps = { slug: string };

type Choice =
  | { key: "here"; name: string }
  | { key: string; name: string; local: LocalWorkspaceSummary }
  | { key: string; name: string; hosted: HostedWorkspaceSummary };

// What the template adds, in a few lines: its page, each collection and its views, the rows.
export function contentsOf(bundle: TemplateBundle): string[] {
  const databases = new Set(bundle.databases.map((d) => d.id));
  const lines: string[] = [];
  let rows = 0;
  for (const page of bundle.pages) {
    if (page.parentId && databases.has(page.parentId)) {
      rows++;
      continue;
    }
    const database = bundle.databases.find((d) => d.id === page.id);
    if (database) {
      const views = database.definition.views.map((v) => v.name);
      lines.push(
        views.length > 1
          ? `${page.title}, a collection with ${views.slice(0, -1).join(", ")} and ${views.at(-1)}`
          : `${page.title}, a collection`,
      );
    } else if (page.id === bundle.rootId) lines.push(`${page.title}, a page on how to use it`);
    else lines.push(page.title);
  }
  if (rows > 0) lines.push(`${rows} example ${rows === 1 ? "page" : "pages"} to start from`);
  return lines;
}

type Top = Place & { id: string; title: string };

// The top level, or the top of each teamspace the person is in and of Private while teamspaces show.
function useTops(workspaceId: string, me: string | null): Top[] {
  const teamspaces = useQuery("workspace.teamspaces", { workspaceId }).data;
  const mine = useQuery("teamspace.memberships", me ? { workspaceId, userId: me } : null).data;
  const top: Top = { id: "top", title: "The top level", parentId: null };
  if (!me || !teamspacesShown(teamspaces)) return [top];
  const joined = teamspaces.filter((t) => mine.some((m) => m.teamspaceId === t.id));
  return [
    ...joined.map((t) => ({
      id: `space:${t.id}`,
      title: spaceName(t, true),
      parentId: null,
      teamspaceId: t.id,
    })),
    { id: "space:private", title: "Private", parentId: null, teamspaceId: null },
  ];
}

export function InstallDialog({ close, props }: { close: () => void; props: unknown }) {
  const app = useApp();
  const workspaceName = useWorkspaceName();
  const { api, state } = useAccount();
  const { slug } = (props ?? {}) as Partial<InstallProps>;
  const summary: TemplateSummary | null = slug ? templateSummary(slug) : null;
  const [bundle, setBundle] = useState<TemplateBundle | null>(null);
  const [hosted, setHosted] = useState<HostedWorkspaceSummary[]>([]);
  const [picked, setPicked] = useState("here");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signedIn = state.status === "signed-in";
  const here = app.workspace.workspaceId;
  const tops = useTops(here, state.status === "signed-out" ? null : state.user.id);
  const [place, setPlace] = useState<Place & { name: string }>({ parentId: null, name: "" });
  const [placing, setPlacing] = useState(false);
  const [candidates, setCandidates] = useState<FindCandidate[] | null>(null);

  useEffect(() => {
    if (!slug) return;
    let live = true;
    void loadBundle(slug).then((loaded) => {
      if (live) setBundle(loaded);
    });
    return () => {
      live = false;
    };
  }, [slug]);

  // Other workspaces it can go into: the account's cloud workspaces, and this device's.
  useEffect(() => {
    if (!api || !signedIn) return;
    let live = true;
    api.workspaces().then(
      (list) => live && setHosted(list),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, signedIn]);
  const others: Choice[] = [
    ...(signedIn ? hosted : [])
      .filter((w) => w.id !== here)
      .map((w) => ({ key: `hosted:${w.id}`, name: w.name, hosted: w })),
    ...(api?.localWorkspaces() ?? [])
      .filter((w) => !w.current)
      .map((w) => ({ key: `local:${w.id}`, name: w.name, local: w })),
  ];

  if (!slug || !summary) {
    return (
      <Modal isOpen isDismissable onOpenChange={(open) => !open && close()} size="sm">
        <Dialog aria-label="Template not found" className="flex flex-col gap-3 p-5">
          <Heading slot="title" className="text-base font-medium text-gray-900">
            Template not found
          </Heading>
          <p className="text-sm text-gray-600">
            There is no template called “{slug ?? ""}” in this version of Lydie.
          </p>
          <div className="flex justify-end">
            <Button size="sm" onPress={close}>
              Close
            </Button>
          </div>
        </Dialog>
      </Modal>
    );
  }

  const choices: Choice[] = [{ key: "here", name: workspaceName }, ...others];
  const choice = choices.find((c) => c.key === picked) ?? choices[0]!;

  const cancel = () => {
    clearPending(app.storage);
    close();
  };
  // A promise chain, not try/catch: the React Compiler skips components with try blocks.
  const add = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    if ("local" in choice || "hosted" in choice) {
      // The window reopens there; that window adds it (see `pending.ts`).
      const target = "local" in choice ? choice.local.id : choice.hosted.id;
      writePending(app.storage, { slug, target });
      const moved =
        "local" in choice
          ? api!.openLocalWorkspace(choice.local.id)
          : api!.openScope({ kind: "hosted", workspaceId: choice.hosted.id });
      moved.catch((e: unknown) => {
        clearPending(app.storage);
        setError(errorText(e));
        setBusy(false);
      });
      return;
    }
    installTemplate(app, slug, {
      parentId: place.parentId,
      ...(place.teamspaceId === undefined ? {} : { teamspaceId: place.teamspaceId }),
    }).then(
      () => {
        clearPending(app.storage);
        close();
      },
      (e: unknown) => {
        setError(errorText(e));
        setBusy(false);
      },
    );
  };
  const signIn = () => {
    writePending(app.storage, { slug });
    close();
    app.overlays.open("account.signIn", {
      reason: `Sign in to add “${summary.title}” to a cloud workspace.`,
    });
  };

  return (
    <Modal isOpen isDismissable onOpenChange={(open) => !open && cancel()} size="md">
      <Dialog aria-label={`Add ${summary.title}`} className="flex flex-col gap-4 p-5">
        <div className="flex items-start gap-3">
          {summary.icon && (
            <span aria-hidden className="text-3xl leading-none">
              {summary.icon}
            </span>
          )}
          <div className="flex flex-col gap-1">
            <Heading slot="title" className="text-base font-medium text-gray-900">
              {summary.title}
            </Heading>
            <p className="text-sm text-gray-600">{summary.description}</p>
          </div>
        </div>
        {bundle && (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs font-medium text-gray-500">What it adds</p>
            <ul className="flex list-disc flex-col gap-0.5 pl-5 text-sm text-gray-700">
              {contentsOf(bundle).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {choices.length > 1 ? (
          <Select
            label="Add to"
            selectedKey={choice.key}
            onSelectionChange={(key) => setPicked(String(key))}
          >
            {choices.map((c) => (
              <SelectItem key={c.key} id={c.key}>
                {c.key === "here" ? `${c.name} (this workspace)` : c.name}
              </SelectItem>
            ))}
          </Select>
        ) : null}
        {choice.key === "here" &&
          (placing ? (
            <PagePicker
              label="Put it in"
              tops={tops}
              candidates={candidates}
              onCancel={() => setPlacing(false)}
              onPick={(id) => {
                const top = tops.find((t) => t.id === id);
                const page = candidates?.find((c) => c.id === id);
                setPlace(
                  top
                    ? { ...top, name: top.title }
                    : { parentId: id, name: page?.title || "Untitled" },
                );
                setPlacing(false);
              }}
            />
          ) : (
            <p className="text-sm text-gray-600">
              It goes in{" "}
              <span className="text-gray-900">{place.name || `${choice.name}, at the top`}</span>.{" "}
              <Button
                variant="ghost"
                size="xs"
                className="-mx-1 align-baseline text-gray-900 underline"
                onPress={() => {
                  setPlacing(true);
                  void loadFindCandidates(app).then(setCandidates, () => setCandidates([]));
                }}
              >
                Choose another place
              </Button>
            </p>
          ))}
        {api && !signedIn && (
          <p className="text-sm text-gray-600">
            Want it in a cloud workspace?{" "}
            <Button
              variant="ghost"
              size="xs"
              className="-mx-1 align-baseline text-gray-900 underline"
              onPress={signIn}
            >
              Sign in or create an account
            </Button>
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" size="sm" onPress={cancel}>
            Cancel
          </Button>
          <Button size="sm" onPress={add} isPending={busy}>
            {choice.key === "here" ? "Add" : `Open ${choice.name} and add`}
          </Button>
        </div>
      </Dialog>
    </Modal>
  );
}
