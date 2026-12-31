# AGENTS.md - @lydie/plugin-account

Built-in plugin: account, workspaces and the local → hosted hand-off.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `app.services.account.call`); no SQL, no
  filesystem.
- Every user-visible action is an operation (contract or hosted API).
- Select elements in tests by role, label or test id, never by styling classes.
- Permissions: `account` (the hosted account: sign-in, workspaces, the hand-off).

## Loading

The dialogs (sign-in, hand-off, new workspace) and the settings pages (Account, Security & access) are `src/lazy.tsx`: each is its
own chunk with its own Suspense (an overlay or a settings page has none around it), all fetched once
the app is idle after activation (`preloadAccountUi`). What a window shows at once (the status item,
the workspace menu sections, the notices, `HostedBanner`) stays in the plugin's main chunk.

Components use `failureOf` (`format.ts`) instead of `try`: the React Compiler skips a component
whose `try` has a `finally`, a `throw` or a condition in it.

## What it does

"Continue with Google" and "Continue with Apple" (`AppleButton`, whose look Apple decides, and which
shows only once the server lists Apple: `api.signInProviders`) sign in or make an
account through `api.signInWith`; Security says which of them the account uses. Signing in (with its code step) and deleting the account are the shared screens `signIn` and `deleteAccount`
(`@lydie/plugin-api/screens`), over this window's `AccountApi` in `src/screens.ts`: steps, what is asked for and what is said when
it fails are their drivers'. Creating an account and resetting a password are only here. The workspace menu is not the phones'
screen `workspaces`: it lists this device's workspaces and folders too, and signing out is a row of another menu.

Only active when the composition offers `app.services.account`. Sign in / create account dialog
(`account.signIn`, email + password), the workspace menu section (`WorkspaceSection`: this
browser's workspace or, on desktop, the recent folders with their parent folder as a hint; the
account's cloud workspaces; "New cloud workspace…", "Open folder…" where `openFolder` exists,
"Copy to cloud…"; a switch that fails is a toast) and its last section (`AccountSection`,
after the settings plugin's row: sign in, or "Sign out" as the last row; every action row
has an icon), the hand-off
dialog (`account.handoff`: choose a new or existing hosted workspace → dry-run summary → progress
→ "Open"; reopening switches the window's scope), the sidebar status item (nothing in a local window, where signing in and copying to the cloud are
in Settings and the command palette, except "Sign in to open your workspace" when the window was
meant to open a cloud one; in a hosted one the sync state with a details popover: pending changes, last synced,
retry time, Retry now, Sign in, refused changes with dismiss), the Account settings page,
the palette's "Switch workspace" group (`switch-workspace.tsx`: a command per workspace of the
menu's list other than this window's, titled with its name, so typing a name finds it as
"Switch workspace › Name"; a name two of them share says where the local one is; not bindable),
and `HostedBanner` (signed out / no longer a member: the workspace is missing from the
account's list; sync stuck
behind another tab, `SyncDetails.stuck`, with "Reload Lydie tabs" where `sync.reloadTabs`
exists, which the status popover also offers in place of Retry now; an app too old for the
server, `SyncDetails.outdated`, with "Reload Lydie" on the web and "update Lydie" on desktop,
whose update offer is the changelog plugin's), which the web app renders
under the content. Offline has no banner: nothing is at risk, and the status item
says so (the shell shows it in the tab row while the sidebar is collapsed).

What follows the account's workspace list while the window is open (the palette's commands, the
cloud workspace remembered for the local notice, `HostedBanner`) uses `watchWorkspaces`
(`watch-workspaces.ts`), never `api.workspaces()` of its own: one request at startup, one per
focus, and in a hosted window one a minute and one when a change is refused. The banner watches
with this plugin turned off too. Menus and dialogs ask when they open.

The Account page opens with the avatar (`AvatarCard.tsx`, `AvatarEditor` from the UI package):
the picture at 96 px, "Choose a doodle" (the ten scribbles and six pens, `scribbleImage`), "Draw
your own" (`ScribbleCanvas`, `drawnScribbleImage`); a new account starts with a random doodle. Saving calls
`api.setImage`, so it follows the account into every workspace. The workspace list shows each
synced workspace's picture (`image` from `workspaces()`; this window's name and picture live,
`useWorkspaceName`, `useWorkspaceImage`). A new cloud workspace made by a move takes this
workspace's name as it is now (`workspaceDetails`).

Passwords: "Forgot password?" under the password in the sign-in dialog switches it to the email
alone (prefilled) and `api.requestPasswordReset`, which ends on the same message whether or not
there is an account (`RESET_SENT`); the emailed link finishes on the web app's
`/reset-password` page. The Security & access page has "Change password…" for an account with a
password (`signInMethods`; an account that signs in only with Google or Apple sees that and no row): `ChangePasswordDialog`
(current, new twice, "Sign out my other devices"), `api.changePassword`. The rules and messages
are `format.ts` (`newPasswordProblem`, `passwordMessage`, unit-tested).

Two-step verification (LYD-384): the sign-in dialog asks for a code from the authenticator app (or
a backup code) when `signIn` rejects with "two_factor_required". The Security & access page
(`Security.tsx`) turns it on (`TwoFactorDialog`: password → QR code and setup key → code → backup
codes), off, or makes new backup codes; accounts without a password (Google or Apple only) see why it does
not apply. Its dialog is rendered by the page, not opened as an overlay, which would close
Settings. "Signed-in devices" lists `authSession.list` (this device first) with sign-out per
device and for all others. The page's other lists (`Access.tsx`) are the person's API tokens and
connected apps in all their workspaces, each with what it may do and "Revoke access"; a workspace
that does not answer is named. "Agents & API" (settings plugin) makes tokens and lists the open
workspace's. Nothing ends another kind of access: a reset or signing out devices leaves tokens and
apps, and the page and the reset page say so.

"Delete account" (`DeleteAccountSection.tsx`, the page's last section; `DeleteAccountDialog`,
rendered by the page) runs `api.deleteAccount`: the password, or for an account without one a
sign-in in the last 10 minutes, plus a code with two-step verification. Refusals are in plain
words (`deleteAccountMessage`): an owner of a workspace with other members is told which ones to
hand over or delete first. The account then signs out and its copy leaves the device.

In the workspace menu a recent folder other than this window's has a "Remove from the list"
button (`forgetLocalWorkspace`): the folder and its files stay on disk. This browser's own
workspace has no such action: it is the only copy of its pages.

"New cloud workspace…" creates the workspace with `gettingStarted: true` (the server adds the
Getting started page); the hand-off does not, since it brings its own pages.

Words (plan §8, "Lydie Cloud: words and pricing"): the service is "Lydie Cloud", a workspace in it a
"cloud workspace", the hand-off "Move to cloud…" for this browser's workspace and "Copy to cloud…"
for a folder (`toCloud(api)` in `sign-up.ts`: a move where `handoff.discard` exists). "Sync" is only the state of a cloud workspace
(Syncing, Synced, Offline). "Lydie Cloud is free for now. Fair use applies." is said in the new
workspace dialog and under Plan on the Account page.

Local notice (`local-notice.ts`, `LocalNotice` in `index.tsx`, a `SidebarNotice` card registered as
a sidebar notice (`ctx.notices`), not a banner over the content): so nobody writes in this browser's workspace believing it is their cloud one. The device
remembers the cloud workspace opened last and when (`cloud`, set when a hosted window opens) and
where each local workspace was copied to (`copied`, set when a hand-off succeeds). With
either, this browser's workspace (not a folder) shows the card: signed out, "Signed out… What you
write here stays in this browser" with Sign in; signed in, "In this browser only" with "Open X" and
"Move to cloud…". Dismiss hides that kind (`localNotice`,
unit-tested). The hand-off dialog preselects the workspace copied to before, and its summary says
that pages already there stay as they are (a second copy brings new pages, not edits to old ones).

A move (LYD-422): when a run copied everything (ok, no missing files, no page the target already
had; pages another workspace has are copied again as separate pages, after the review says so), "Open X" calls
`handoff.discard()` and then reopens, so this browser's workspace is gone and there is one place
for the notes. Anything short of that leaves it, with the local notice.

After signing in (`after-sign-in.ts`, `afterSignIn` unit-tested; also after a provider sign-in
comes back; `at` is the page asked for before it, opened in the workspace the window goes to): a
local window with no page changed (`handoff.changedSince(since)`, since a cloud
workspace was last open on this device) reopens on the cloud workspace used last, else one of the
person's own. With pages changed the hand-off dialog opens on a question (`HandoffProps.ask`):
"You edited 2 documents in this browser while signed out. Move…?", with Move (plans and runs
straight away, then opens the workspace; a plan with something to read shows the review step
first), Not now (opens the workspace; the pages stay in this browser) and "Don't ask again"
(`bring.never`: later sign-ins just open the workspace). An account with no cloud workspace yet
is not asked anything in this browser's workspace: the hand-off dialog opens on `move`
(`HandoffProps.move`, "Setting up Lydie Cloud"), which creates a cloud workspace with this
workspace's name, moves everything and opens it, stopping only at the review when the plan has
something to read. The same move fills a cloud workspace of the person's own that has no pages
(`summary.targetDocuments` 0, on a device that never got to a cloud workspace): a first move that
created it and stopped. A window that opens signed in on such a device (`how: "start"` from
`activate`) finishes that move, and does nothing else. The steps that choose a workspace open by
themselves only for a folder of an account with no cloud workspace. A workspace the steps
created is chosen from then on, so a retry never makes a second one. A folder window stays as it
is. The browser copy is forgotten only when the plan left nothing behind, which excludes pages the
target already had (LYD-423). `continueAfterSignIn` never rejects and never stays silent: the
sign-in dialog has closed by then, so a failure (or a workspace list the core did not answer) is
an error toast with "Try again". An email sign-up skips the list and the count (a new account has
neither) and goes straight to the move; the device's own questions (pages changed, the dry run)
time out instead of holding the move up.

Anyone can create a Lydie Cloud account: signed out, every entry point offers sign in, and the
sign-in dialog switches to "Create an account".

The window's scope never changes while it is open: switching workspaces, signing out of a hosted
window or finishing a hand-off reopens it (`account.openScope`, `openLocalWorkspace`). On desktop a
switch replaces the window: another window shows the workspace and this one closes.
