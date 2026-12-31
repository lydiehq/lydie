# AGENTS.md - Lydie client (public repo)

The open-source Lydie client: a writing app that works on a folder of Markdown files (local mode) or
against a hosted workspace. Web and Electron from one React app, and an iOS app (SwiftUI) on the same core.
Licence: AGPL-3.0; the packages marked MIT below are MIT.

## Packages

| Package                          | Purpose                                                                                                    | May depend on                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `@lydie/contract` (MIT)          | Operation and query definitions (Zod 4), event schemas. Generates OpenAPI, MCP tool schemas, CLI help.     | nothing internal                                                           |
| `@lydie/runtime`                 | Runs operations in-process over ports (`Db`, `Blob`, `Search`, `Events`, `Clock`, `Actor`).                | contract                                                                   |
| `@lydie/store`                   | Local SQLite schema and domain queries through the PowerSync client SDK. The only package that writes SQL. | contract, runtime                                                          |
| `@lydie/markdown` (MIT)          | Lydie Markdown ⇄ ProseMirror, splice-preserving save, three-way merge. Runs headless.                      | nothing internal                                                           |
| `@lydie/editor` (MIT)            | TipTap 3 extensions matching the `@lydie/markdown` schema.                                                 | markdown, plume, plume-web, plume-lydie                                    |
| `@lydie/plume` (MIT)             | Rich-text engine for native text views: ProseMirror state, a text model and a view protocol. No DOM.       | nothing internal                                                           |
| `@lydie/plume-web` (MIT)         | Plume's preset inside prosemirror-view: the web runs the keymap, commands and input rules the phone runs.  | plume                                                                      |
| `@lydie/plume-yjs` (MIT)         | Binds a Yjs fragment to a Plume session in y-prosemirror's layout, without a view.                         | plume                                                                      |
| `@lydie/plume-lydie` (MIT)       | Lydie's blocks, keys, commands and input rules as a Plume definition (data), for every surface.            | plume (markdown, plume-web, plume-yjs in tests)                            |
| `@lydie/ui` (MIT)                | Design system: react-aria-components + Tailwind 4.                                                         | nothing internal                                                           |
| `@lydie/platform`                | Interface for folders, windows, menu actions, updater, secure storage, services. Types, small helpers.     | nothing internal                                                           |
| `@lydie/plugin-api` (MIT)        | The public plugin surface.                                                                                 | contract, platform, ui, editor                                             |
| `@lydie/app`                     | Plugin host: layout, routing, loader, command palette. No features of its own.                             | everything above                                                           |
| `@lydie/bridge-fs`               | File bridge: folder ⇄ database. Node, and the browser (`/browser`).                                        | store, markdown, contract, runtime                                         |
| `@lydie/sync`                    | Cloud sync peer.                                                                                           | contract, runtime, store, sdk                                              |
| `@lydie/relay`                   | Device side of a sync engine that keeps one Yjs document per page. Behind a dev switch.                    | contract, markdown, editor                                                 |
| `@lydie/relay-folder`            | Keeps a folder (through the file bridge) and the pages of `@lydie/relay` in step. Not in the apps yet.     | relay, bridge-fs, store, contract, runtime, markdown                       |
| `@lydie/host`                    | What a native app needs above the core: its workspace, account, images, capture. No UI, no platform.       | contract, runtime, store, sync, markdown, plume* (editor in tests)         |
| `@lydie/sdk` (MIT)               | Generated TypeScript client for the hosted API.                                                            | contract                                                                   |
| `@lydie/connectors-sdk` (MIT)    | The `Connector` interface, the render kit (site Markdown, safe HTML) and the connector contract suite.     | contract, markdown                                                         |
| `@lydie/connectors`              | The built-in connectors (GitHub, WordPress, webhook), their registry and fakes of their destinations.      | connectors-sdk, markdown, editor                                           |
| `@lydie/publishing`              | The publishing engine: runs publications through connectors over a host port, and an in-memory host.       | contract, runtime, markdown, connectors-sdk                                |
| `@lydie/agents`                  | Chats with coding agents: starts one the person has installed and speaks ACP to it. Node only.             | platform                                                                   |
| `@lydie/mcp-local`, `@lydie/cli` | Local MCP server and CLI over the runtime.                                                                 | contract, runtime, store, bridge-fs (cli also mcp-local)                   |
| `plugins/*`                      | Built-in features.                                                                                         | `@lydie/plugin-api` only                                                   |
| `apps/web`, `apps/desktop`       | Thin shells implementing `@lydie/platform`.                                                                | every package above but cli (mcp-local: desktop, relay: web) + `plugins/*` |
| `apps/clipper`                   | Web clipper browser extension: saves a page to an inbox (`inbox.capture`), cloud or folder.                | contract, markdown, editor, ui                                             |
| `apps/ios`                       | The iPhone app: SwiftUI over the shared core in JavaScriptCore, and PlumeKit for the text.                 | contract, runtime, store, markdown, sync, host, plume*                     |
| `apps/android`                   | The Android app: Compose over the same core in Hermes. It reads pages and cannot edit their text yet.      | as `apps/ios`                                                              |

The "May depend on" column is enforced by `scripts/check-boundaries.ts` (`bun run check:boundaries`),
which is authoritative: change the table there first, then here.

## Rules

- Nothing here may import from outside this repository.
- Plugins import only `@lydie/plugin-api`. If a plugin needs something the API lacks, extend the API.
- UI code (`ui`, `app`, `plugins/*`) never writes SQL or touches the filesystem.
- Every user-visible action is an operation in `@lydie/contract`.
- Generated files are committed. Regenerate, do not hand-edit.

## Commands

```bash
bun install
bun run check          # lint:types, format:check, typecheck, test, check:boundaries, check:private,
                       # check:generated
bun run format         # bun fmt; config is [fmt] in bunfig.toml (format:check to verify)
bun run typecheck      # bun check in every package (use `bun check --no-script` at this root)
bun run test           # bun test ./scripts, then every package's `test` script
bun --filter=@lydie/platform run test   # one package (or `cd` into it and run `bun test`)
bun run dev:web        # web app on http://localhost:3000
bun run dev:desktop    # Electron app
bun run bench          # seeds 10k notes, a 5k-row database and a 2k-block document; runs the store
                       # budgets and prints one line per measurement (median, p95, budget, ok/OVER)
bun run design         # the native apps' colours, sizes and page icons, from the web's theme and
                       # artwork (design:check: whether they are up to date)
bun run screens        # the screens' Swift, Kotlin, JSON Schema, recordings and parity table, from the
                       # contracts (packages/contract/src/screens/README.md); screens:fuzz plays them at random
bun --filter=@lydie/host run speed   # what a person does, timed over the core against what a phone needs
bun scripts/checks/commit-complete.ts <path>...   # before a commit by path: what it would leave behind
bun run bench:markdown # @lydie/markdown parse/save timings (seed document, help vault if downloaded)
bun run seed --out <file.sqlite>   # the same seeded database, for manual testing
bun run seed:demo --out <folder>   # a realistic workspace (someone's notes, journal, projects,
                                   # three databases) as a folder to open in the app; the
                                   # content is scripts/seed/demo.ts, written through operations
bun e2e/dashboards-shots.ts        # in apps/web, with `bun run dev` running: seeds the four
                                   # dashboard pages of scripts/seed/dashboards.ts (collections,
                                   # chart views, widgets) in a fresh browser profile and saves a
                                   # picture of each to /tmp
```

## CI

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests, with Bun pinned to the
version used locally (`BUN_VERSION`; bump it with Bun). No secrets.

- `checks`: `bun install --frozen-lockfile`, then format:check, typecheck, test,
  check:boundaries, design:check, check:private (no tracked file names the hosted core or a real home folder;
  `scripts/check-private.ts`) and check:generated (`generate --check` in `@lydie/sdk`, and the
  screens' types),
  then lint and the lint rule tests (see "Lint").
  A pull request runs only the tests its change can reach (`scripts/test-affected.ts`: the
  packages it touches and everything depending on them; a change outside the packages runs all);
  `main` runs all of them, so a test the selection missed still fails within a merge.
- `secret-scan`: gitleaks over the commits a push or pull request adds. Made-up secrets in tests
  are allowed by path in `.gitleaks.toml`.
- Speed: the Linux jobs turn `fsync()` into a no-op (`eatmydata`; the runner is thrown away), the
  Windows jobs keep Defender's real-time scanning out of the workspace.
- `web-e2e`: `apps/web` `test:e2e`, `test:e2e:links`, `test:e2e:screens` and `test:e2e:try` in Chromium. `apps/clipper` `test:e2e` (the
  extension loaded in Chromium). Also `test:e2e:databases` (collections) and `test:e2e:settings`. Not run:
  `test:perf:databases` (performance budgets) and `test:e2e:hosted` (needs a hosted core).
- `windows-tests`: the same tests as `checks` on Windows (`.gitattributes` gives every checkout
  LF, whatever `core.autocrlf` says).
- `desktop-e2e`: `apps/desktop` `test:e2e` against the built Electron app on Linux (under
  `xvfb-run`, with AppArmor's user-namespace restriction lifted for Chromium's sandbox) and
  Windows; macOS is in `macos.yml`. Suites that cannot run on an OS skip themselves there with `describe.skipIf` and an
  entry in `scripts/checks/ledger.ts` (`swipe.e2e.ts`: macOS only).

`.github/workflows/engines.yml` runs beside it, for the iOS app and the engines: `rust` (the port with its
library built and required), `planted-bugs` (the slow gate, a job for each set), `recordings-browser` (Chromium and WebKit; also the web app's own editor, `packages/editor/e2e`),
`conformance` (the core on both stores, the screens, `scripts/`), `android` (the Android app and its suites on the JVM), `comments` and `corpus`.

`.github/workflows/macos.yml` has what needs a Mac: `desktop-e2e` on macOS and `swift` (the screens' Swift, the hosted
engine in JavaScriptCore, the iOS app's logic). It runs at night, by hand (`gh workflow run macos.yml --ref <branch>`:
do that for a change to macOS or Swift code) and, the desktop suite only, in every release. Never for a pull request:
GitHub often has no macOS runner for a while, and a job that gets none turns the run red.

`nightly.yml` runs at night or when asked
(`gh workflow run nightly.yml --ref <branch> -f minutes=2`), never for a pull request: it fuzzes the engines and the
core for an hour with a new seed, simulates sync, holds the core, the web app and the desktop app to speed budgets
(the apps' with a wide allowance for the runner), mutates the Rust ports and
tries the libraries' newer releases. A failure's log has its seed and its artifact the smallest case.

## Tests

- Bun's test runner: import from `bun:test` (`mock`, `spyOn` instead of `vi.*`). Unit tests are
  co-located as `*.test.ts(x)`. A package without tests has no `test` script.
- DOM tests: the package's `bunfig.toml` sets `[test] preload = ["./test/setup.ts"]`, which calls
  `GlobalRegistrator.register()` from `@happy-dom/global-registrator`. Rendering to a string
  (`react-dom/server`) needs no DOM.
- End-to-end tests are `e2e/*.e2e.ts`: the default `bun test` run skips them (no `.test` in the
  name), and the package's `test:e2e` script runs them explicitly, e.g.
  `bun test --timeout 60000 ./e2e/*.e2e.ts`. They use `bun:test` with the Playwright library;
  Bun's `expect` has no `expect.poll`, so wait with locators (`locator.waitFor()`,
  `filter({ hasText })`) or a small poll helper (`apps/desktop/e2e/poll.ts`).
  - Desktop: `playwright-core`'s `_electron.launch()` against the built app (`out/`); `test:e2e`
    builds first.
  - Web: `playwright`'s `chromium.launch()`; the suite starts `vite preview` on a free port in
    `beforeAll` and stops it in `afterAll` (`apps/web/AGENTS.md`, "Tests"). Browsers come from
    `bunx playwright install chromium`.

### When a test earns its place

A test earns its place by catching a realistic bug no other test catches. Name that bug first;
otherwise extend the nearest test or write none. Test count and coverage are not targets.

- Scratch tests: write whatever helps while you work, then delete it before committing unless it
  passes the bar above. Scratch means one test per branch of a function you just wrote, expected
  values read off the implementation, a restated lookup table, "still calls X" after a refactor,
  or "the schema accepts my input". Covering new code is not a reason to keep a test.
- Worth testing: what loses or corrupts a person's notes (Markdown round trips, the
  splice-preserving save, three-way merge, the file bridge and the database agreeing, sync and
  conflicts, undo), permissions and access, migrations, operations' outcomes, real external formats
  (a Notion export, a feed, a folder another program changed), and regressions (check the test
  fails without the fix).
- Not worth testing: copy, labels, icons, class names, constants, defaults that are no rule,
  forwarding and getters, what the compiler or Zod already checks, library mechanics (React Aria,
  ProseMirror, TanStack), and generated files (`check:generated` covers drift).
- Test a shared rule once, where it lives. A contract rule is tested in `@lydie/contract` or
  `@lydie/runtime`, not again in every package that calls the operation; integration and
  end-to-end tests prove wiring, not the case matrix again. A rule every operation follows is one
  table that walks the registry, so a new operation is covered without a new test.
- Run at the cheapest level: a pure function by table over a store, a store over a backend, a
  backend over a browser. An end-to-end test is for a journey that only works with the real app
  around it; prefer extending one of the existing suites to adding a file.
- Derive expected values by hand, never from the code under test or the same helper.
- Assert outcomes (the document, the file on disk, the rows, the error), not private functions or
  incidental call order. A refusal asserts the specific error and that nothing was written.
- One behaviour per test. A small table for distinct cases, without branching inside it or rows
  that hit the same path. Assertions run unconditionally.
- Mock only what is outside: the network, the clock, the platform. Never mock `@lydie/store` or
  SQLite: use a real store on a temporary or in-memory database.
- When deleting coverage, name the test that still covers it, or why the deleted one protected
  nothing. Do not extend a test that breaks these rules: replace the part you touch.

### Waiting, timing and order

Flaky tests turn `main` red after their PRs went green. CI runners are slower than a laptop,
Windows most of all.

- Never wait a fixed time for something to happen (`setTimeout(r, 20)`, `Bun.sleep`,
  `waitForTimeout`): wait for the outcome. In the DOM, `findBy…` or `waitFor` from Testing
  Library; elsewhere a poll on the condition with a deadline (`waitFor` in
  `packages/bridge-fs/src/test-utils.ts`, `apps/desktop/e2e/poll.ts`); in Playwright, locators.
  A sleep is right only to prove that something does not happen, and then it is short and says so.
- Control time (`setSystemTime`, an injected clock or debounce) rather than outwaiting it.
- No test depends on another's leftovers or order: fresh folders, databases and ids per test,
  removed in `afterEach`.
- A test that failed on CI and passed on a rerun is a bug: fix it or delete it, the same day.
  Never add `retry`.

## Checks

- **Silence is not success.** A test never skips, returns early or exits 0 because something is missing:
  it fails and says what to install. What cannot run on a machine is in `scripts/checks/ledger.ts` with its reason;
  `checks.test.ts` fails on a skip, or a suite no workflow runs, that is not there. A runner that finds no
  cases fails, and there are never fewer recordings than `floors.json` says.
- **A recording is a specification.** A changed expectation is reviewed apart from the code that needs it,
  and its commit says why the old one was wrong.
- Never record everything again to make code pass. Look at which recordings differ first, and account for each.
- What is generated is recorded twice, and must be the same both times. The record scripts check it.
- A check counts once it has been seen to fail, on a planted bug or a mutant.
- A flaky test is fixed or deleted. One switched off meanwhile is in `QUARANTINE` with a date, and the build
  fails from that day on.

## State

Make modes explicit. Plain unions and reducers, no state-machine library.

1. One mode, one value: a discriminated union (`{ kind: "idle" } | { kind: "saving"; text }`), not
   parallel booleans and nullables. Data that exists in one mode lives on that variant.
2. Transitions in one place: a reducer or `transition(state, event)` that returns the same state
   for an event that is illegal in the current one, not `set({ status })` from many places.
3. What opens, connects, starts or loads also has its ending states (`closing`/`closed`). New work
   is refused while closing; reopening waits for the close to finish.
4. Re-check after every await: capture what the work started from (a generation, a request id, the
   state object) and apply the result only if it is still current, including after unmount,
   cancel, sign-out or close.
5. Done means done: clear "dirty", "pending" or a checkpoint only after the work succeeded. Failure
   is a state the code can see and leave (retry), never a silent "clean".
6. A memoised load (`x ??= load()`) resets on failure, so the next call retries.
7. A persisted status changes by compare-and-set (`... WHERE status = ANY($from)`), and the caller
   handles 0 rows. One transition table per status enum, next to the enum.
8. UI actions refuse while pending (`useAsyncAction`); inline edits commit once (`useInlineEdit`),
   both from `@lydie/ui` and `@lydie/plugin-api`. A multi-step action keeps the steps that
   succeeded, so a retry resumes instead of repeating them.
9. Timers, listeners and AbortControllers belong to the state that created them and are cleared
   when it is left.

## Code style

TypeScript strict with `noUncheckedIndexedAccess`; `import type` for types; `type` over `interface`.
Packages export TypeScript source directly. React 19 with React Compiler and function-declaration
components. Zod 4. Colours: light-mode Tailwind classes with `bg-surface`/`bg-elevated` and
`gray-950/N` overlays instead of white/black; dark mode follows from the theme (see
`packages/ui/AGENTS.md`, "Colours and dark mode"). No uppercase text anywhere in the UI (no `uppercase` class, no all-caps labels): section titles are sentence case, `text-xs font-medium`. Components `PascalCase.tsx`, other files `kebab-case.ts`. oxlint lints;
`bun fmt` decides formatting and import order. Our own lint rules are in `scripts/lint-plugin.ts`:
`lydie/icon-button-tooltip` (a button that shows only an icon needs a tooltip; see `packages/ui/AGENTS.md`)
and `lydie/person-avatar` (an `Avatar` gets an `image`; draw a person by user id with `PersonAvatar` from
`@lydie/plugin-api`, which finds their picture; off in the web app's playground).

### Lint

Lint is Bun's own linter, configured under `[lint]` in `bunfig.toml` (rules, overrides, ignores, our
plugin); formatting is `[fmt]` there. No lint or format packages are installed.

- `bun run lint`: the rules that need no types, in a second or two. `bun run lint <paths>` lints some
  files, `bun run lint --changed` the ones that differ from `main`.
- `bun run lint:types`: also the rules that need types, which type checks the repo first. `bun run check`
  and CI run this one.

## Contributing

Open an issue describing the change before a large pull request. Plugins, connectors and importers are
the preferred contribution surface. Disclose AI assistance in the pull request description.

## Heavy commands, one at a time in each lane

This machine has 8 cores and 16 GB. Several builds, simulators and test suites at once ran it out of
memory and disk, and it restarted. Run anything heavy through `scripts/heavy.sh <command>`, which
queues it behind the others: a build (`cargo`, `swift build`, `xcodebuild`, `build.sh`), a simulator
or browser run, a fuzzer, or a whole package's tests. A typecheck or one test file is not heavy.

There are two lanes, served first come, first served, one command in each: `ios` (anything under
`apps/ios` or PlumeKit, `xcodebuild`, `simctl`, `swift build` and `swift test`, which share one build
folder and one simulator) and `main` (everything else). The lane is guessed from the command and the
folder; `HEAVY_LANE=ios` or `main` says it outright. A command is stopped after 60 minutes with all it
started (`HEAVY_MAX_MIN` changes that): plan a run to fit, and split what does not. Never edit
`scripts/heavy.sh` while commands wait in it.

- Write the code first. Typecheck as you go. Run heavy checks once, when a piece is finished.
- Run the tests for what you touched, not every package: `bun scripts/test-affected.ts <base>` finds
  them.
- A typecheck is light: `bun check` in a package takes under a second. Use it freely.
- Swift: compile to see that it builds (`apps/ios/build.sh -compile`), without a simulator. One
  simulator is shared by everyone; `apps/ios/verify.sh` builds once and replays the recordings on it.
  Do not create simulators of your own.
- Rust: `cargo check` while writing, one shared target folder, release builds only for a fuzz run.
- No fuzz run longer than ten minutes here: long runs belong to the nightly workflow.
