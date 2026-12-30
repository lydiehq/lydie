// Version history on a folder whose git this device has not said yes to: the page shows what this
// device uses (snapshots) and asks, and "Use git" is the yes.
import { afterEach, expect, test } from "bun:test";

import { HostProvider } from "@lydie/plugin-api";
import type { AppApi, HostBridge, Observable } from "@lydie/plugin-api";
import type {
  FolderSettings,
  FolderSettingsPatch,
  VaultApi,
  VersionHistoryState,
} from "@lydie/plugin-api/hosted";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { FilesAndLinksPage } from "./FilesAndLinks.tsx";

afterEach(cleanup);

test("asks before using the folder's git on this device", async () => {
  let settings: FolderSettings = {
    attachmentsFolder: "attachments",
    exclude: [],
    newNoteLocation: "root",
    newNoteFolder: null,
    linkFormat: "wiki",
    linkPath: "shortest",
    versionHistory: "git",
  };
  let state: VersionHistoryState = { active: "snapshots", gitNeedsConsent: true };
  const listeners = new Set<() => void>();
  const versionHistory: Observable<VersionHistoryState> = {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const patches: FolderSettingsPatch[] = [];
  const vault: VaultApi = {
    folder: "/notes",
    mcp: null,
    settings: {
      get: async () => settings,
      current: () => settings,
      async set(patch) {
        patches.push(patch);
        settings = { ...settings, ...(patch as Partial<FolderSettings>) };
        state = { active: "git", gitNeedsConsent: false };
        for (const listener of listeners) listener();
        return settings;
      },
      subscribe: () => () => {},
      versionHistory,
    },
  };
  const app = {
    services: { vault },
    workspace: { mode: "folder" },
    notify() {},
    storage: { get: () => undefined, set() {}, subscribe: () => () => {} },
  } as unknown as AppApi;
  const host = { app, appFor: () => app } as unknown as HostBridge;
  render(
    <HostProvider host={host}>
      <FilesAndLinksPage />
    </HostProvider>,
  );

  expect(
    await screen.findByText("This folder keeps its history in git. Use git on this device?"),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: /Keep versions with/ }).textContent).toContain(
    "Snapshots",
  );
  // "Use git" is enabled once the folder's settings have loaded, which can be after the
  // question shows: that comes from the version history, which answers at once.
  const useGit = screen.getByRole("button", { name: "Use git" });
  await waitFor(() => expect(useGit.hasAttribute("disabled")).toBe(false));
  await act(async () => {
    fireEvent.click(useGit);
  });
  expect(patches).toEqual([{ versionHistory: "git" }]);
  expect(screen.queryByText(/Use git on this device/)).toBeNull();
  expect(screen.getByRole("button", { name: /Keep versions with/ }).textContent).toContain("Git");
});
