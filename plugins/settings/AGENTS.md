# AGENTS.md - @lydie/plugin-settings

Built-in plugin: the settings window.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `app.services.account.call`); no SQL, no
  filesystem.
- Every user-visible action is an operation (contract or hosted API).
- Select elements in tests by role, label or test id, never by styling classes.
- Permissions: `account`, `vault`, `device` and `plugins` (account and workspace pages, the
  folder's settings and MCP server, the app lock, privacy mode, quick-capture shortcut and app updates, turning
  plugins on and off). Settings → Plugins lists what every plugin declares and why one did not start.

## What it does

The settings window (`overlay:settings`), opened by Mod+, (`core.openSettings`), from the workspace
menu, or a deep link `/settings/<page>/<path>` (web only, through the overlay's `url`: the open
page is the overlay's props, which the host keeps in the address bar; the URL follows the open page and Back
closes it). Layout after the owner's settings format: header (search, title, close), navigation of
contributed pages grouped by `SettingsPageDef.group` (`navigation.ts`, unit-tested), the page, and
an optional details panel (`SettingsDetailsPanel` from `@lydie/ui`). On a phone (below `md`,
`useNarrow`) the settings fill the screen (the dialog removes the Modal's margin and corners
through `:has`) and the navigation and the page take turns: `/settings` is the list (search in
the header, no jump to the first page), `/settings/<page>` the page with "‹ Settings" (Back to
settings) in the header; focus moves to the page's title and back to the list entry. Desktop
layout is unchanged; the phone layout lives in `max-md:` classes. The search (`searchSettings`)
finds pages and the sections they declare (`SettingsPageDef.sections`, titled as their
`SettingsSection`): a section is listed under its page, and choosing it opens the page and scrolls
to it (`revealSection`, which waits for sections that show late). Add a new section to its page's
`sections`, with its rows' labels as keywords. A page that lists data passes a function of the
app instead, asked each time the search runs, and marks each row `data-settings-section` (Plugins:
one per plugin, so "templates" finds Plugins › Templates). The command palette's keys (Mod+K) focus the search
instead of opening the palette; a field that records a shortcut has `data-records-keys` and gets
the key itself. Escape closes the innermost
layer first. Closing fades out like the other dialogs: the Modal closes, and the overlay is
closed once the content has unmounted (`CloseWhenGone`); the host closing it (Back) is instant.

The navigation has three groups (`GROUP_ORDER` in `navigation.ts`), by what a setting belongs to.
Put a page where its reason holds, and do not add a group for one page:

- **Workspace**: the workspace that is open, the same for everyone in it. General, Members,
  Teamspaces, Files & links, Import and export, Publishing, Activity.
- **Personal**: the person, whatever workspace is open. Account, Preferences, Keyboard shortcuts.
- **App**: Lydie itself and what plugs into it. Plugins, Agents & API, Chats, Vim, About. A page
  that names no group lands here.

Pages: General (group "Workspace": a synced workspace's picture, `NotebookEditor` saved with
`workspace.setImage`, owners and admins only; "Delete workspace" for a cloud workspace's owner,
`DeleteWorkspace.tsx`: type the name, `workspace.delete`, then the window opens another cloud
workspace or this device's own; workspace name, `workspace.rename` (not in a folder
window, whose name is its folder's; owners and admins in a cloud workspace)), Preferences (group
"Personal", `pages/Preferences.tsx`, what applies to this device whatever workspace is open: theme, reduce motion, editor font (Default, Serif, Mono; each choice drawn in itself)/font size/line width/spellcheck, on Windows and Linux desktops "Keep Lydie running when its windows are closed" (`KeepRunningSetting.tsx` over `app.keepRunning`), and on desktop a Privacy section, `PrivacySetting.tsx`: the app lock
(`AppLockSetting.tsx` over `app.appLock`: turn on, lock now, change, turn off, idle time, Touch ID)
and "Hide from screen sharing" over `app.screenCapture`), Keyboard shortcuts (group "Personal"; record, conflict detection with "Use it here", clear, reset,
reset all, filter; commands with `bindable: false` are left out unless they still have a key), Files & links (listed only in folder windows, `app.services.vault`: attachments folder, excluded
folders, link format and path, and what keeps version history (snapshots, git or off), kept in the folder's `.lydie/workspace.json`), Plugins (on/off
per device via `app.plugins`, applied on reload), Agents & API (local MCP server toggle under "On this computer", shown only in folder
workspaces, hosted MCP URL with copyable client configs (`mcp-snippets.ts`: API token or OAuth),
connected OAuth apps with Disconnect (the question names what the grant allowed), hosted API URL, personal API tokens of the hosted workspace:
create with access (read and write, read only, or only add to the inbox and to collections that take clips: `inbox:write`) and
expiry, secret shown once and filled into the configs, revoke; for a Lydie admin (`AccountUser.admin`), an
inbox-only token also shows a web clipper key (`encodeClipperKey`), marked Alpha), Import and export
(`pages/ImportExport.tsx`, `/settings/import-export`; Import: the `importer` contributions by
`order`, each with Import, which opens `ImportDialog.tsx` in the page (not an overlay; the open
importer is the page's path, `/settings/import-export/notion`, so Home can open one directly): the
importer's instructions, a drop zone and "Choose file…", reading with progress (Stop), a summary
(`import-summary.ts`: pages, collections with their pages, files and their size) with what did not
carry over (files the workspace cannot attach are skipped after reading and named once), then `runImport` with a progress bar per phase (Stop keeps what was written; `import-run.ts` holds the run, so the dialog can be closed meanwhile and a notice tells the end), and the
result with "Open" (closes Settings, opens the root page); a cloud workspace is told the pages
upload in the background. Export: "Export workspace" runs `workspace.export` through `export.ts`, on the
hosted API for synced workspaces (`account.callContract`), else the window's runtime; a local
export shows its progress as a percentage on the button (`OperationOptions.onProgress`). A hosted
export's link and a backup's are saved with `app.download` (desktop: a save dialog; Chromium: the
file picker; then a toast with the saved name; other browsers: their own download), and the
button shows the download's progress (LYD-376): a percentage when the size is known (backups),
else the amount so far, since a hosted export is a zip made as it is sent (`ProgressButton`,
`downloadProgress`). A browser workspace's zip is a blob URL, clicked as a link. Synced workspaces also get automatic backups off/daily/weekly with the kept
zips (`backup.get`, `backup.setFrequency`, `backup.downloadUrl`); folder and browser workspaces
say in one line why there are none), Activity (group "Workspace", `pages/Activity.tsx`, LYD-304:
the workspace activity log, `activity.list`. Read where the workspace lives (`activity/source.ts`):
a synced window asks the hosted API through `account.callContract`, since its replica only has
this device's rows; folder and browser windows run it on the window's runtime. An answer of
`unknown_operation`/`internal` (an older core) shows "Activity is not available". Search on titles
(debounced), an "Add filter" popover of people (members, or "You" locally, plus agents by app
and the system seen in what was loaded: `activity/filters.ts`, `toQuery`) and event groups
(hosted windows also get Members, Sharing, Teamspaces, Integrations and tokens, Workspace
settings: `eventGroups(hosted)`; every type is in exactly one group, threads aside; a link
`/settings/activity/by/<ref>/…` (`activityPathFor`, e.g. from a page's "Who worked on this")
sets the people filter to exactly those refs (`linkedFilters`), and changing the filters drops
the path), chips
to remove them, headings Today / each of the last 7 days / weeks to 60 days / months
(`activity/groups.ts`), "Load more" on `nextCursor`. Each row is a sentence
(`activity/describe.ts`, one describer per type; a page that still exists is a link with its
current title, closing the settings; a change to the workspace itself has no target and names
its `data.subject`: "invited maya@example.com as a member", "changed Maya's role from member to
admin", "shared Roadmap with Maya (can edit)", "connected WordPress", "could not publish Roadmap
to Blog"). A session's page count leaves rows without a target out. Consecutive rows of one agent session fold into "Claude
Code made 14 changes in 6 pages" (`activity/sessions.ts`), expandable; Undo, for sessions the
signed-in person's agent ran (`history.listSessions`), asks "Undo 5 changes by Claude Code?",
counting what the undo acts on (the session's journal entries not undone yet,
`undoableSessions`; not the summary's activity count), runs `history.undoSession` and says how
many changes were undone and why any were skipped, then reloads), About (version, licence,
source; with `app.updater`, an Updates row, `pages/UpdatesRow.tsx`: where the updater is,
"Check for updates" (which also downloads what it finds, as the background check does),
"Restart to update" once downloaded, a "Download" link to the release for a build that cannot
install it; a background check's error shows only after the person checked). Command: "Export
workspace" (`settings.export`).

Theme commands: "Switch to light/dark theme", "Use system theme", and "Toggle dark mode"
(`settings.theme.toggle`, Mod+Shift+L as in Notion: the opposite of what shows, so it leaves
"system"). The default is light (`DEFAULTS.theme`, mirrored in `apps/web/public/theme.js`).

Text size commands: "Bigger text", "Smaller text", "Default text size" (`settings.textBigger`,
`settings.textSmaller`, `settings.textReset`) step the editor font size through `FONT_SIZES`
(`text-size.ts`, unit-tested). No default keys, since a browser's Mod+= and Mod+- are its zoom;
the desktop's View menu sends them on Mod+=, Mod+- and Mod+0, and the Font size row says so there.

Preferences are per device (`app.storage`, keys in `preferences.ts`); `applyPreferences` applies
theme (`.dark`/`.system` on `<html>`, and `app.setColorScheme` for native menus), `data-reduce-motion` on `<html>` (off follows the
system; mirrored in `theme.js`), `--editor-font-size` (also in `theme.js`; it scales the whole
document and its column, see `@lydie/ui`'s editor-content.css), `data-editor-font` on `<html>` for
Serif and Mono (also in `theme.js`; unset for Default), `--page-text-width` (the line
width, in `--doc-rem`, so it grows with the text; unset for the default) and `spellcheck` on
`<html>`. "New documents" (`NewNoteSetting.tsx`, on Files & links) is the
folder's setting in folder windows (top level, next to the current note, or a folder path, saved
together with the path), which the host's New document command reads; other windows always put
new documents at the top level.

## Tests

`bun test` (navigation, search and its sections, Mod+K, deep links, the phone's list and back button, shortcut recording and conflicts; the activity
page's wording, date groups, session folding and filters, and `pages/Activity.test.tsx` against a
fake backend: sessions and Undo, hosted reads, an older server, retry; `import-summary.test.ts`; `pages/UpdatesRow.test.tsx`: check, download, restart, the release
link, quiet errors; `pages/Agents.test.tsx`: who sees a clipper key, what disconnecting says).
End-to-end: `apps/web/e2e/settings-team.e2e.ts`.
