# Lydie

An open-source Notion alternative with no block limit: pages and databases on a folder of Markdown
files, or in a shared workspace. Web and desktop (Electron) from one React app.

The folder is plain Markdown that Obsidian also opens; its format is specified at
[developers.lydie.co/folder-format](https://developers.lydie.co/folder-format).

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

Requires [Bun](https://bun.sh) 1.4 or later.

```bash
bun install
bun run dev:web     # http://localhost:3000
bun run check       # lint, format check, typecheck, tests, package boundaries
```

## Layout

- `packages/` libraries: contract, runtime, store, markdown, editor, ui, platform, plugin-api, app, and more
- `plugins/` built-in features, each a plugin that uses only `@lydie/plugin-api`
- `apps/` the web and desktop shells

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
