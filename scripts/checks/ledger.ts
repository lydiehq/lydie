// What does not run everywhere, and why. checks.test.ts reads the repository and fails on a skip, a
// suite or a quarantine that is not here, and on an entry that is no longer true.

// "platform": another of CI's machines runs it. "script": the named script turns it on, in CI.
// "known": test.failing, for a bug that is known: it fails the day the bug is gone.
export type Skip = {
  file: string;
  count: number;
  kind: "platform" | "script" | "known";
  why: string;
};

export const SKIPS: readonly Skip[] = [
  {
    file: "packages/host/src/page-title.test.ts",
    count: 1,
    kind: "known",
    why: "a title that could not be saved is lost",
  },
  {
    file: "packages/contract/src/folder/plan.test.ts",
    count: 1,
    kind: "known",
    why: "a long name in Japanese is too long for Linux: a product decision",
  },
  {
    file: "packages/connectors/src/webhook.test.ts",
    count: 1,
    kind: "known",
    why: "a page taken down a second time is told under the first's id, which receivers drop",
  },
  {
    file: "apps/desktop/e2e/clipper.e2e.ts",
    count: 1,
    kind: "platform",
    why: "Windows registers the relay in its registry; macOS and Linux run it, with Chromium",
  },
  {
    file: "apps/desktop/src/main/clipper-server.test.ts",
    count: 1,
    kind: "script",
    why: "test:e2e, which builds the clipper's relay",
  },
  {
    file: "apps/desktop/src/main/clipper-setup.test.ts",
    count: 1,
    kind: "platform",
    why: "who may open a socket's folder, which Windows says in another way",
  },
  {
    file: "apps/desktop/e2e/keep-running.e2e.ts",
    count: 1,
    kind: "platform",
    why: "the tray keeps the app running on Linux and Windows; on macOS every app stays",
  },
  {
    file: "apps/desktop/e2e/optimistic.e2e.ts",
    count: 1,
    kind: "platform",
    why: "Linux cannot keep a window out of screen capture; macOS and Windows run it",
  },
  {
    file: "apps/desktop/e2e/swipe.e2e.ts",
    count: 1,
    kind: "platform",
    why: "trackpad swipes are macOS's, which runs on pull requests",
  },
  {
    file: "apps/desktop/src/main/agents.test.ts",
    count: 2,
    kind: "platform",
    why: "one for Windows' paths, one for the others'",
  },
  {
    file: "apps/web/e2e/flows.e2e.ts",
    count: 2,
    kind: "platform",
    why: "only Chromium lets a driver compose text; CI runs Chromium",
  },
  {
    file: "packages/agents/src/command.spawn.test.ts",
    count: 1,
    kind: "platform",
    why: "Windows' command files",
  },
  {
    file: "packages/agents/src/command.test.ts",
    count: 1,
    kind: "platform",
    why: "how macOS and Linux find a command",
  },
  {
    file: "packages/bridge-fs/src/close.test.ts",
    count: 1,
    kind: "platform",
    why: "only Windows refuses to delete an open file",
  },
  {
    file: "packages/bridge-fs/src/files.test.ts",
    count: 1,
    kind: "platform",
    why: "needs a disk that tells a.md from A.md: Linux's",
  },
  {
    file: "packages/bridge-fs/src/versions.test.ts",
    count: 1,
    kind: "platform",
    why: "a shell script as git's hook; Linux runs it",
  },
  {
    file: "packages/bridge-fs/src/windows-paths.test.ts",
    count: 2,
    kind: "platform",
    why: "one for Windows' names, one for the others'",
  },
  {
    file: "packages/editor/e2e/shared.e2e.ts",
    count: 1,
    kind: "platform",
    why: "only Chromium has an input method a driver can use; the engines workflow runs it there",
  },
  {
    file: "packages/editor/src/extensions/notion-shortcuts.test.ts",
    count: 1,
    kind: "platform",
    why: "the shortcuts away from macOS; Linux runs it",
  },
  {
    file: "packages/host/test/speed/machine.test.ts",
    count: 1,
    kind: "platform",
    why: "Windows' thread clock is too coarse for it",
  },
  {
    file: "packages/bridge-fs/src/extract-pool.test.ts",
    count: 1,
    kind: "script",
    why: "test:corpus, on a vault that is downloaded",
  },
  {
    file: "packages/bridge-fs/src/index.test.ts",
    count: 1,
    kind: "script",
    why: "test:corpus, on a vault that is downloaded",
  },
  {
    file: "packages/markdown/src/syntax.test.ts",
    count: 1,
    kind: "script",
    why: "test:corpus, on a vault that is downloaded",
  },
  {
    file: "packages/plugin-api/src/teamspaces.test.ts",
    count: 1,
    kind: "platform",
    why: "goes when TEAMSPACES_UI is on: the feature is hidden until then",
  },
  {
    file: "packages/plume-yjs/test/host-suite.ts",
    count: 1,
    kind: "known",
    why: "a line made another kind of block is a new Yjs element: what someone else types in it then is lost",
  },
  {
    file: "packages/plume-yjs/test/y-tiptap/upstream.ts",
    count: 1,
    kind: "known",
    why: "y-tiptap's own tests that do not apply, each with its reason in not-applicable.ts beside it",
  },
  {
    file: "packages/plume-web/test/replay-suite.ts",
    count: 1,
    kind: "known",
    why: "a recording marked `differs` must go on differing",
  },
  {
    file: "packages/plume/native/ios/UITests/KeyboardTests.swift",
    count: 2,
    kind: "platform",
    why: "simulators without a swipe keyboard or a second keyboard; run by hand (uitest.sh)",
  },
];

// Suites no workflow of this repository runs.
export const NOT_IN_CI: Readonly<Record<string, string>> = {
  "apps/web/e2e/databases.e2e.ts": "budgets a shared runner cannot hold: run before a release",
  "apps/web/e2e/databases-perf.e2e.ts": "budgets a shared runner cannot hold: run before a release",
  "apps/web/e2e/perf.e2e.ts": "budgets a shared runner cannot hold: run before a release",
  "apps/web/e2e/hosted.e2e.ts": "needs a hosted server",
  "apps/web/e2e/settings-team.e2e.ts": "needs a hosted server",
  "apps/web/e2e/threads-hosted.e2e.ts": "needs a hosted server",
  "packages/host/test/hosted.live.ts": "needs a hosted server",
  "packages/host/test/hosted-body.live.ts": "needs a hosted server",
  "packages/sync/test/sync.live.ts": "needs a hosted server",
};

// A flaky test that is switched off for a while: it also has an entry above. The build fails from
// the day `until` on, so that nobody forgets it.
export type Quarantine = { file: string; test: string; until: string; why: string };

export const QUARANTINE: readonly Quarantine[] = [];
