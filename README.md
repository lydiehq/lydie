# Lydie

An open-source Notion alternative with no block limit: pages and databases on a folder of Markdown
files, or in a shared workspace. Web and desktop (Electron) from one React app.

The folder is plain Markdown that Obsidian also opens; its format is specified at
[developers.lydie.co/folder-format](https://developers.lydie.co/folder-format).

## v3, on this branch

Three pieces are our own, so that every platform has the same editor, the same core and the same screens:

- **Plume** ([packages/plume](packages/plume/README.md)): the editor's engine, over ProseMirror's state. A native text view talks to it in
  JSON, and the web editor runs the same rules inside ProseMirror's view.
- **The core host** ([packages/host](packages/host/AGENTS.md)): the TypeScript core (operations, SQLite, sync) in a bare JavaScript engine,
  with what a native app needs above it.
- **Screen contracts** ([packages/contract/src/screens](packages/contract/src/screens/README.md)): what a screen shows and what a person can
  do on it, as state, actions and effects. A platform only draws.

What holds them together (counted on 28 December 2026; `scripts/checks/floors.json` keeps recordings from going missing):

- **Recordings**, replayed on each side: 379 of the editor, 254 of the core (86 operations), 105 of the screens.
- **The parity table** ([parity.md](packages/contract/generated/screens/parity.md)): 221 actions and effects of 18 screens, and which app
  does each. CI fails on a gap without a reason.
- **Seven fuzzers**: five for the Rust engine against the JavaScript one, one for the core, one for the screens.
- **The sync simulator** ([packages/sync/simulation](packages/sync/simulation/README.md)): seven facts that must hold whatever goes wrong,
  and the 16 plans that once broke one. One of them still does (`known.ts`).

| Where           | The interface                                             | The editor                                             |
| --------------- | --------------------------------------------------------- | ------------------------------------------------------ |
| iPhone          | Swift, all 18 screens on contracts                        | PlumeKit, a native text view                           |
| Web and desktop | React, the desktop in Electron; five screens on contracts | TipTap's view with Plume's rules                       |
| Android         | The core runs in Kotlin (`apps/android`); no screens yet  | Not started; `native/ANDROID.md` in Plume is the brief |

**Decided**: the desktop stays on Electron until the web interface runs on contracts.
**Not decided**: whether an app gets the engine in Rust ([packages/plume-rs](packages/plume-rs/README.md)). It is in none. It replayed all
302 recordings there were before the newest change to the JavaScript engine, which it does not have yet (`SPEC.md`, "Changes").
Measurements on a device will decide.

Where to start reading:

| To change                           | Read                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| Anything                            | `AGENTS.md`: the package map, the rules, the checks                                    |
| What typing, a key or a paste does  | `packages/plume/README.md`, then `SPEC.md`; Lydie's own blocks: `packages/plume-lydie` |
| What a screen says or allows        | `packages/contract/src/screens/README.md`                                              |
| How a screen looks                  | `apps/ios/AGENTS.md`; on the web, the plugin's `AGENTS.md` and `packages/ui`           |
| What an operation does, or its undo | `packages/runtime/AGENTS.md` and `conformance/README.md`                               |
| Sync                                | `packages/sync/AGENTS.md` and `simulation/README.md`                                   |
| A colour or a size                  | `packages/ui/AGENTS.md`, then `bun run design` for the native apps                     |
| A new platform                      | `packages/runtime/AGENTS.md`, "A new host"                                             |

## Lydie v2

**Lydie v2 is a ground-up rebuild, in alpha.** Expect rough edges and keep backups of your notes. The
old app (v1) is at the `v1` tag.

![An essay open in Lydie, with the notes that link to it in the panel beside the text](.github/screenshot.png)

## Download

The desktop app is at [lydie.co/download](https://lydie.co/download) and on the
[releases page](https://github.com/lydiehq/lydie/releases).

- **Mac**: macOS 13 or later, Apple silicon or Intel.
- **Windows**: Windows 10 or later, x64 or Arm. The installer is not signed yet, so SmartScreen
  warns the first time: click **More info**, then **Run anyway**.
- **Linux**: AppImage or `.deb` (Debian, Ubuntu), x64 or Arm.
- **Browser**: [app.lydie.co](https://app.lydie.co), no account needed.

## Community

- **Questions, ideas and your setups**: [GitHub Discussions](https://github.com/lydiehq/lydie/discussions).
  The [roadmap](https://github.com/lydiehq/lydie/discussions/34) is pinned there.
- **Bugs**: [open an issue](https://github.com/lydiehq/lydie/issues).
- **Reddit**: [r/lydie](https://www.reddit.com/r/lydie/).

## Running

Requires [Bun](https://bun.sh) 1.5, the version CI uses.

```bash
bun install
bun run dev:web     # http://localhost:3000
bun run check       # lint, format check, typecheck, tests, package boundaries
```

## Layout

- `packages/` libraries: contract, runtime, store, markdown, editor, ui, platform, plugin-api, app, and more
- `plugins/` built-in features, each a plugin that uses only `@lydie/plugin-api`
- `apps/` the web and desktop shells, the iPhone app and the web clipper

See `AGENTS.md` for the package map and rules.

## Plugins

Every built-in feature is a plugin on `@lydie/plugin-api`. That is how the app is organised
internally, not yet a way to extend it:

- The plugin API is experimental and may change without notice.
- Third-party plugins cannot be loaded yet.
- Plugins run with the app's full access, with no sandbox or permissions yet. That is why only the
  built-in plugins are loaded.

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org).

Signing is being set up: Windows releases are not signed yet, and their file names end in
"-unsigned".

The Windows installers on the [releases page](https://github.com/lydiehq/lydie/releases) and the
`Lydie.exe` inside them are built from this repository by `.github/workflows/release.yml` on
GitHub-hosted runners and signed from there. Libraries from other projects inside the app
(Electron's files, SQLite, PowerSync, @parcel/watcher) are shipped as published, not signed by us.

- Committers and reviewers: [members of the lydiehq organization](https://github.com/orgs/lydiehq/people)
  (today [@lsalling](https://github.com/lsalling)). Pull requests from anyone else are reviewed by a
  member before they are merged.
- Approvers: [owners of the lydiehq organization](https://github.com/orgs/lydiehq/people?query=role%3Aowner).
  Every signed release is approved by hand.

Privacy: see the [privacy policy](https://lydie.co/privacy). Without an account the desktop app
sends your documents nowhere; it connects to GitHub to check for and download updates, to Google's
servers for spellchecker dictionaries (Windows and Linux; no text is sent), and to api.lydie.co only
when you sign in to Lydie Cloud. The full policy is at
[lydie.co/code-signing](https://lydie.co/code-signing).

## Licence

AGPL-3.0 (see `LICENSE`). Packages marked MIT in `AGENTS.md` are MIT, each with its own `LICENSE`.
