// A page's history: who worked on it (people and agents, at its top right), and the versions the
// workspace keeps, what one said, and putting it back. Everything goes through the contract's
// activity.list, doc.listVersions, doc.getVersion and doc.restoreVersion; which backend keeps
// the versions (snapshots, git, the hosted server) is not this plugin's business.
import {
  definePlugin,
  docIdOf,
  formatDateTime,
  useApp,
  usePeople,
  useQuerySelect,
} from "@lydie/plugin-api";
import type { DocumentVersion, TabInfo } from "@lydie/plugin-api";
import {
  Button,
  EmptyState,
  focusRingInsetClass,
  HistoryAnticlockwiseRegular,
  NoDocumentIllustration,
  VersionsIllustration,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";

import { changesSince } from "./changes.ts";
import { versionTitle } from "./format.ts";
import { RELOAD_DELAY_MS, useMe, WhoWorkedButton } from "./WhoWorked.tsx";

type Loaded = { id: string; versions: DocumentVersion[] } | { id: string; error: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const TEXT =
  "max-h-64 overflow-auto rounded-md bg-gray-950/5 p-2 font-mono text-xs break-words whitespace-pre-wrap";

// What the page gained and lost since a version, or all the version said.
export function VersionText({ id, markdown }: { id: string; markdown: string }) {
  // Undefined while it loads; null for a page whose text is not on this device.
  const now = useQuerySelect("doc.get", { id, includeBody: true }, (s) =>
    s.isLoading ? undefined : (s.data[0]?.body?.markdown ?? null),
  );
  const [whole, setWhole] = useState(false);
  if (now === undefined) return <p className="text-xs text-gray-400">Loading…</p>;
  const changes = now === null ? null : changesSince(markdown, now);
  return (
    <>
      {changes?.length === 0 && (
        <p className="text-xs text-gray-500">The page reads the same now.</p>
      )}
      {whole || !changes ? (
        <div className={TEXT}>{markdown}</div>
      ) : (
        changes.length > 0 && (
          <>
            <p className="text-xs text-gray-500">
              Changed since: <ins className={ADDED}>added</ins>{" "}
              <del className={REMOVED}>removed</del>
            </p>
            <div className={TEXT} data-testid="version-changes">
              {changes.map(({ skipped, pieces }, i) => (
                <div key={i}>
                  {(skipped > 0 || i > 0) && <div className="text-gray-400">…</div>}
                  {pieces.map(({ kind, text }, j) =>
                    kind === "added" ? (
                      <ins key={j} className={ADDED}>
                        {text}
                      </ins>
                    ) : kind === "removed" ? (
                      <del key={j} className={REMOVED}>
                        {text}
                      </del>
                    ) : (
                      <span key={j}>{text}</span>
                    ),
                  )}
                </div>
              ))}
            </div>
          </>
        )
      )}
      {changes && (
        <Button size="xs" variant="ghost" className="self-start" onPress={() => setWhole(!whole)}>
          {whole ? "Show what changed" : "Show the whole version"}
        </Button>
      )}
    </>
  );
}

const ADDED = "rounded-xs bg-green-100 text-green-800 no-underline";
const REMOVED = "rounded-xs bg-red-100 text-red-800 line-through";

function VersionsPanel({ activeTab }: { activeTab: TabInfo | null }) {
  const app = useApp();
  const id = docIdOf(activeTab?.path);
  // Every save moves `updatedAt`, so the list follows the document.
  const updatedAt = useQuerySelect(
    "doc.get",
    id ? { id } : null,
    (s) => s.data[0]?.document.updatedAt ?? null,
  );
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [open, setOpen] = useState<{ versionId: string; markdown: string | null } | null>(null);
  const showing = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const people = usePeople();
  const me = useMe();

  // A document not listed yet at once; the listed one after an edit, once the edits pause.
  const listed = useRef<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    const load = () =>
      app.backend
        .execute("doc.listVersions", { id, limit: 50 })
        .then(({ versions }) => {
          listed.current = id;
          if (live) setLoaded({ id, versions });
        })
        .catch((error: unknown) => live && setLoaded({ id, error: message(error) }));
    const timer = setTimeout(load, listed.current === id ? RELOAD_DELAY_MS : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [app, id, updatedAt]);

  if (!id) {
    return (
      <EmptyState
        title="No document open"
        illustration={<NoDocumentIllustration size="sm" />}
        description="Earlier versions of the open document show here."
      />
    );
  }
  if (!loaded || loaded.id !== id)
    return <p className="px-3 pt-2.5 text-sm text-gray-400">Loading…</p>;
  if ("error" in loaded) {
    return <EmptyState title="No version history" description={loaded.error} />;
  }
  if (loaded.versions.length === 0) {
    return (
      <EmptyState
        title="No versions yet"
        illustration={<VersionsIllustration size="sm" />}
        description="A version is kept when this document changes."
      />
    );
  }

  const show = (version: DocumentVersion) => {
    if (open?.versionId === version.id) {
      showing.current = null;
      setOpen(null);
      return;
    }
    showing.current = version.id;
    setOpen({ versionId: version.id, markdown: null });
    app.backend
      .execute("doc.getVersion", { id, versionId: version.id })
      .then(({ markdown }) =>
        setOpen((now) =>
          now?.versionId === version.id ? { versionId: version.id, markdown } : now,
        ),
      )
      .catch((error: unknown) => {
        // Another version opened meanwhile, or none: this failure is not on screen.
        if (showing.current !== version.id) return;
        showing.current = null;
        setOpen(null);
        app.notify({
          title: "Could not open the version",
          description: message(error),
          kind: "error",
        });
      });
  };

  const restore = async (version: DocumentVersion) => {
    const ok = await app.confirm({
      message: "Restore this version?",
      detail: "The document will read as it did then. What it says now is kept as a version.",
      confirmLabel: "Restore",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await app.backend.ops.doc.restoreVersion(
        { id, versionId: version.id },
        { scope: app.historyScope(), label: "Restore version" },
      );
      showing.current = null;
      setOpen(null);
      app.notify({ title: "Version restored", kind: "success" });
    } catch (error) {
      app.notify({ title: "Could not restore", description: message(error), kind: "error" });
    }
    setBusy(false);
  };

  return (
    <ul
      aria-label="Versions"
      className="flex flex-col gap-0.5 pt-1 pb-2"
      data-testid="versions-panel"
    >
      {loaded.versions.map((version) => {
        const expanded = open?.versionId === version.id;
        return (
          <li key={version.id} data-testid="version">
            <button
              type="button"
              aria-expanded={expanded}
              className={`${focusRingInsetClass} flex w-full flex-col items-start rounded-lg px-3 py-1 text-left text-gray-600 hover:bg-gray-950/3 aria-expanded:bg-gray-950/5`}
              onClick={() => show(version)}
            >
              <span className="w-full truncate text-sm font-medium">
                {versionTitle(version, people, me)}
              </span>
              <span className="text-xs text-gray-500">{formatDateTime(version.createdAt)}</span>
            </button>
            {expanded && (
              <div className="flex flex-col gap-2 px-3 pt-1 pb-2">
                {open.markdown === null ? (
                  <p className="text-xs text-gray-400">Loading…</p>
                ) : (
                  <VersionText id={id} markdown={open.markdown} />
                )}
                <div>
                  <Button
                    size="xs"
                    variant="secondary"
                    isDisabled={busy || open.markdown === null}
                    onPress={() => void restore(version)}
                  >
                    Restore this version
                  </Button>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export const versionsPlugin = definePlugin({
  id: "versions",
  name: "History",
  description: "Who worked on a page, people and agents, and its earlier versions.",
  // account: a synced window reads who worked on a page from the hosted API.
  permissions: ["account"],
  activate(ctx) {
    ctx.documents.register({
      id: "versions.who",
      slot: "actions",
      order: 1,
      component: WhoWorkedButton,
    });
    // Every kind of workspace answers the version operations; a backend that cannot says why in
    // the panel.
    ctx.panels.register({ id: "versions", title: "History", order: 30, component: VersionsPanel });
    ctx.commands.register({
      id: "versions.show",
      title: "Show version history",
      icon: <HistoryAnticlockwiseRegular />,
      group: "View",
      run: ({ app }) => app.panels.show("versions"),
    });
  },
});

export default versionsPlugin;
