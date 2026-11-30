// At the top right of a connected collection, before its •••: the source's name, and a menu to
// sync, add, fill in, change or disconnect. A feed also syncs by itself when its collection opens
// (at most every AUTO_SYNC_MS, per device).
import { useApp, useDeviceSetting, useQuery } from "@lydie/plugin-api";
import type { DocumentSlotProps } from "@lydie/plugin-api";
import { useDatabase } from "@lydie/plugin-api/databases";
import { sourceAvailable } from "@lydie/plugin-api/sources";
import type { SourceDef } from "@lydie/plugin-api/sources";
import {
  AddRegular,
  Button,
  CloudRegular,
  ExternalLinkRegular,
  FlashRegular,
  HistoryAnticlockwiseRegular,
  LinkRegular,
  Menu,
  MenuItem,
  MenuSection,
  MenuSeparator,
  MenuTrigger,
  UnlinkRegular,
} from "@lydie/plugin-api/ui";
import { useEffect, useSyncExternalStore } from "react";

import type { AddProps } from "./AddDialog.tsx";
import type { ConnectProps } from "./ConnectDialog.tsx";
import {
  AUTO_SYNC_MS,
  disconnect,
  errorText,
  fillIn,
  runningLabel,
  statusKey,
  subscribeRunning,
  syncNow,
} from "./run.ts";
import type { SyncStatus } from "./run.ts";
import { sourceById } from "./sources/index.ts";

export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (Math.abs(seconds) < 45) return "just now";
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const) {
    if (Math.abs(seconds) >= size || unit === "minute")
      return rtf.format(Math.round(seconds / size), unit);
  }
  return "";
}

// Whether a feed should sync by itself now.
export function dueForSync(status: SyncStatus | null, now = Date.now()): boolean {
  return !status || now - new Date(status.at).getTime() >= AUTO_SYNC_MS;
}

export function SourceButton({ docId }: DocumentSlotProps) {
  const app = useApp();
  const { definition } = useDatabase(docId);
  const docTitle = useQuery("doc.get", { id: docId }).data[0]?.document.title ?? "";
  const stored = definition?.database.config.source ?? null;
  const source = sourceById(stored?.connector);
  const [status] = useDeviceSetting<SyncStatus | null>(statusKey(docId), null);
  const busy = useSyncExternalStore(subscribeRunning, () => runningLabel(docId));
  const settings = stored?.settings ?? {};
  const settingsKey = JSON.stringify(settings);

  // A feed syncs when its collection opens, if it is due.
  useEffect(() => {
    if (!source?.pull || !sourceAvailable(app, source)) return;
    if (!dueForSync(app.storage.get<SyncStatus>(statusKey(docId)))) return;
    const controller = new AbortController();
    void syncNow(app, docId, source, JSON.parse(settingsKey) as Record<string, string>, {
      quiet: true,
      signal: controller.signal,
    });
    return () => controller.abort();
  }, [app, docId, source, settingsKey]);

  if (!stored || !definition) return null;

  const fill = async (lookup: SourceDef) => {
    const result = await fillIn(app, docId, lookup, settings);
    if (!result) return;
    app.notify(
      result.total === 0
        ? { title: "Every page is filled in", description: "Pages with a Link are skipped." }
        : {
            kind: "success",
            title: `Filled in ${result.filled} of ${result.total}`,
            ...(result.missed.length
              ? { description: `No match found for ${result.missed.slice(0, 3).join(", ")}` }
              : {}),
          },
    );
  };
  const run = (task: () => Promise<unknown>) => {
    void task().catch((error: unknown) =>
      app.notify({ kind: "error", title: "Something went wrong", description: errorText(error) }),
    );
  };
  const openConnect = () =>
    app.overlays.open("connectors.connect", {
      databaseId: docId,
      title: docTitle,
    } satisfies ConnectProps);
  const homepage = source?.homepage?.(settings) ?? null;
  const line = source
    ? (source.describe?.(settings) ?? source.name)
    : `“${stored.connector}”, which this app does not have`;

  return (
    <MenuTrigger>
      <Button
        size="xs"
        variant="ghost"
        className="text-gray-600 hover:text-gray-900"
        data-testid="source-button"
        isPending={busy !== null}
      >
        <CloudRegular data-icon="inline-start" />
        {busy ?? source?.name ?? "Unknown source"}
      </Button>
      <Menu placement="bottom end" popoverClassName="min-w-[240px]">
        <MenuSection
          title={
            status
              ? `${line} · ${status.ok ? `synced ${ago(status.at)}` : "last sync failed"}`
              : line
          }
        >
          {source?.kind === "feed" ? (
            <MenuItem
              id="sync"
              icon={<HistoryAnticlockwiseRegular />}
              isDisabled={busy !== null || !sourceAvailable(app, source)}
              onAction={() => run(() => syncNow(app, docId, source, settings))}
            >
              {sourceAvailable(app, source) ? "Sync now" : "Syncs in the desktop app"}
            </MenuItem>
          ) : null}
          {source?.kind === "lookup" ? (
            <MenuItem
              id="add"
              icon={<AddRegular />}
              onAction={() =>
                app.overlays.open("connectors.add", {
                  databaseId: docId,
                  connector: source.id,
                  settings,
                } satisfies AddProps)
              }
            >
              Add from {source.name}…
            </MenuItem>
          ) : null}
          {source?.kind === "lookup" ? (
            <MenuItem
              id="fill"
              icon={<FlashRegular />}
              isDisabled={busy !== null}
              onAction={() => run(() => fill(source))}
            >
              Fill in details
            </MenuItem>
          ) : null}
          {homepage ? (
            <MenuItem
              id="open"
              icon={<ExternalLinkRegular />}
              href={homepage}
              target="_blank"
              rel="noreferrer"
            >
              Open {source?.name}
            </MenuItem>
          ) : null}
        </MenuSection>
        <MenuSeparator />
        <MenuItem id="settings" icon={<LinkRegular />} onAction={openConnect}>
          Change connection…
        </MenuItem>
        <MenuItem
          id="disconnect"
          icon={<UnlinkRegular />}
          danger
          onAction={() => run(() => disconnect(app, docId, source))}
        >
          Disconnect
        </MenuItem>
      </Menu>
    </MenuTrigger>
  );
}
