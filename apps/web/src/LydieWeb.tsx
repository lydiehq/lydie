import { LydieApp } from "@lydie/app";
import type { Host } from "@lydie/app";
import { getInjectedPlatform } from "@lydie/platform";
import { HostedBanner } from "@lydie/plugin-account";
import type { WebStoreOpenError } from "@lydie/store/web";
import { Button, EmptyState, ErrorState, LoadingState } from "@lydie/ui";
import { lazy, Suspense, useEffect, useState } from "react";

import { removeBootShell } from "./boot-shell.ts";
import { bootLabel, bootOnce, onBootProgress } from "./boot.ts";
import { NoWorkspaceError } from "./desktop.ts";
import { DesktopStart } from "./DesktopStart.tsx";
import { EMBED, onDatabaseLost, stealDatabase } from "./early.ts";
import { isNewerDatabaseError, reloadForNewerBuild } from "./newer-build.ts";
import { reloadAllTabs } from "./reload-tabs.ts";
import { OtherTabError } from "./single-tab.ts";

const SLOW_OPEN_MS = 20_000;

// Only after the database failed to open: it brings the database driver, which a desktop window
// never loads otherwise.
const StorageRecovery = lazy(() =>
  import("./StorageRecovery.tsx").then((m) => ({ default: m.StorageRecovery })),
);

// A database that cannot be opened, or one whose notes could not be moved into their folder
// (`FolderMoveError`): both offer a copy of it. `instanceof` would import the driver for its class.
function isStoreOpenError(error: unknown): error is WebStoreOpenError {
  return (
    error instanceof Error &&
    (error.name === "WebStoreOpenError" || error.name === "FolderMoveError")
  );
}

type Boot =
  | { state: "loading"; label: string }
  | { state: "other-tab" }
  | { state: "lost" }
  | { state: "ready"; host: Host }
  | { state: "error"; error: unknown }
  | { state: "start"; start: NoWorkspaceError };

export function LydieWeb() {
  const [boot_, setBoot] = useState<Boot>(() => ({ state: "loading", label: bootLabel() }));

  useEffect(() => {
    let cancelled = false;
    const offProgress = onBootProgress((label) => {
      if (!cancelled) setBoot({ state: "loading", label });
    });
    bootOnce()
      .then((host) => {
        if (cancelled) return;
        setBoot({ state: "ready", host });
        if (EMBED && window.parent !== window) {
          window.parent.postMessage({ type: "lydie:embed-ready" }, "*");
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof OtherTabError) return setBoot({ state: "other-tab" });
        if (error instanceof NoWorkspaceError) return setBoot({ state: "start", start: error });
        console.error(error);
        if (isNewerDatabaseError(error) && !getInjectedPlatform()) {
          setBoot({ state: "loading", label: "Updating Lydie" });
          void reloadForNewerBuild().then((reloading) => {
            if (!reloading && !cancelled) setBoot({ state: "error", error });
          });
          return;
        }
        setBoot({ state: "error", error });
      });
    const offLost = onDatabaseLost(() => {
      if (!cancelled) setBoot({ state: "lost" });
    });
    return () => {
      cancelled = true;
      offProgress();
      offLost();
    };
  }, []);

  useEffect(() => {
    if (boot_.state !== "loading") removeBootShell();
  }, [boot_.state]);

  // Opening takes a second or two. Much longer means another tab holds the database and has
  // stopped answering (it is frozen, asleep or stuck): only reloading the tabs frees it.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (boot_.state !== "loading") return;
    const timer = setTimeout(() => setSlow(true), SLOW_OPEN_MS);
    return () => clearTimeout(timer);
  }, [boot_.state]);

  // The frame from public/boot-shell.js shows meanwhile; the label only appears if it takes a while.
  if (boot_.state === "loading") {
    return (
      <div className="fixed inset-x-0 top-10 bottom-1.5 flex flex-col items-center justify-center gap-4">
        <LoadingState
          label={boot_.label}
          className="animate-[boot-label_200ms_ease-out_1.5s_both] motion-reduce:animate-none"
        />
        {slow && !getInjectedPlatform()?.services && (
          <div className="flex max-w-sm flex-col items-center gap-3 text-center">
            <p className="text-sm text-gray-600">
              This is taking longer than it should. Another Lydie tab in this browser has probably
              stopped responding and is holding your notes.
            </p>
            <Button size="sm" variant="secondary" onPress={() => reloadAllTabs()}>
              Reload Lydie tabs
            </Button>
          </div>
        )}
      </div>
    );
  }
  if (boot_.state === "other-tab" || boot_.state === "lost") {
    return (
      <div className="flex h-dvh items-center justify-center bg-canvas">
        <EmptyState
          title={
            boot_.state === "lost"
              ? "Lydie was opened in another tab"
              : "Lydie is open in another tab"
          }
          description="This browser can only use your notes in one tab at a time."
          action={<Button onPress={stealDatabase}>Use Lydie here</Button>}
        />
      </div>
    );
  }
  if (boot_.state === "start") return <DesktopStart start={boot_.start} />;
  if (boot_.state === "error") {
    if (isNewerDatabaseError(boot_.error) && !getInjectedPlatform()) {
      return (
        <div className="flex h-dvh items-center justify-center bg-canvas">
          <EmptyState
            title="Lydie has been updated"
            description="Your notes were last opened by a newer version of Lydie than this tab is running. Reload to get it."
            action={
              <Button onPress={() => void reloadForNewerBuild({ force: true })}>Reload</Button>
            }
          />
        </div>
      );
    }
    if (isStoreOpenError(boot_.error)) {
      return (
        <Suspense>
          <StorageRecovery error={boot_.error} />
        </Suspense>
      );
    }
    return (
      <div className="flex h-dvh items-center justify-center bg-canvas">
        <ErrorState
          title="Lydie could not open your notes"
          error={boot_.error}
          action={<Button onPress={() => window.location.reload()}>Reload</Button>}
        />
      </div>
    );
  }
  return <LydieApp host={boot_.host} banner={<HostedBanner />} />;
}
