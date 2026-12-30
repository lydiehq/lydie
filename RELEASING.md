# Releasing

The desktop app (macOS, Windows and Linux) is released from a tag by
`.github/workflows/release.yml`. The web
app, the desktop app and the local MCP server with the `lydie` command share one version
(`apps/web/package.json`, `apps/desktop/package.json`, `packages/mcp-local/package.json`).
The npm libraries have their own versions, managed with Changesets (`.changeset/README.md`); they
are not published yet.

## Cutting a release

1. Set the version in `apps/desktop/package.json`, `apps/web/package.json` and
   `packages/mcp-local/package.json`, e.g. `2.0.0-alpha.2`, and commit.
2. Tag the commit and push the tag: `git tag v2.0.0-alpha.2 && git push origin v2.0.0-alpha.2`.
   The tag must be `v` + the version, or the workflow stops.
3. The workflow builds arm64 and x64 for each OS on its own runner, checks the files
   (`apps/desktop/scripts/check-release.ts`), smoke-tests them, tests an update in place (both
   below), runs the desktop suite on macOS (`macos.yml`), checks that the hosted API accepts this build's sign-in
   (`apps/desktop/scripts/check-core.ts`: the core must be deployed with what the build sends
   before it is released) and creates a **draft** release with every platform's files. A version with a prerelease part (`-alpha.2`) becomes a
   GitHub prerelease.
4. Review the draft (notes, files) and publish it. Users see nothing until then: drafts are not in
   the update feed.

A dry run: run the workflow by hand ("Run workflow" on the Actions tab, or
`gh workflow run release.yml --ref <branch>`). It builds, checks and smoke-tests everything and
attaches the files to the run as artifacts (one per OS), without creating a release.

### What a release contains

| OS      | Files (per arch)                                                     | Channel file (alpha)                             |
| ------- | -------------------------------------------------------------------- | ------------------------------------------------ |
| macOS   | `Lydie-<v>-<arch>.dmg`, `Lydie-<v>-<arch>-mac.zip` and its blockmap  | `alpha-mac.yml`: both zips                       |
| Windows | `Lydie-Setup-<v>-<arch>.exe` (NSIS) and its blockmap                 | `alpha.yml`: both installers                     |
| Linux   | `Lydie-<v>-<x86_64\|arm64>.AppImage`, `Lydie-<v>-<amd64\|arm64>.deb` | `alpha-linux.yml` (x64), `alpha-linux-arm64.yml` |

Unsigned Mac and Windows files end in `-unsigned`. Each OS is built by its own job (macOS on
`macos-15`, Windows on `windows-2025`, Linux on `ubuntu-24.04`; the other arch is packaged on the
same runner from prebuilt native modules), and the release job puts the files side by side; the
channel file names differ by OS, so none overwrites another.

The web clipper's relay (`apps/desktop/native/clipper-host.c`) is compiled in each job for both
arches: Xcode's clang on macOS, the runner's LLVM on Windows, `cc` and `aarch64-linux-gnu-gcc` (which
the job installs) on Linux. The build fails when one cannot be compiled (`LYDIE_RELAY_ARCHS`), and
`check-release.ts` when a packaged app has no `clipper-host/`.

- Windows: one installer per arch (not one installer carrying both, which would double the
  download). `alpha.yml` lists both and electron-updater takes the one whose name contains its
  arch. The installer is per user (`%LOCALAPPDATA%\Programs\Lydie`, no admin prompt) and adds
  "Open in Lydie" to folders in Explorer (`apps/desktop/build/installer.nsh`).
- Linux: the AppImage updates itself. The `.deb` installs to `/opt/Lydie`, with
  `lydie.desktop` (the `lydie://` handler) and an AppArmor profile for Ubuntu 24.04. It does not
  update itself: the app says there is a new version and links to the release, and the person
  installs the new `.deb`. (Installing needs root. electron-updater would do it when the app
  quits, with a password prompt for `/bin/bash` after the windows have closed, or nothing at all
  where no polkit agent runs.) The AppImage needs `chmod +x`; it carries its own FUSE.

### Smoke tests

Every build is opened before it is released (`apps/desktop/scripts/smoke.ts`): the app starts
with `--open-folder=<a folder of notes>` and a fresh `LYDIE_USER_DATA`, the notes must reach the
folder's database (better-sqlite3 and PowerSync's extension load), one note written
once while the rest is still being indexed must reach it too (the file watcher listens from the
start), the window must show the workspace and a note in the
sidebar, and the app must then quit by itself, close its databases and exit with 0. It runs on
the Mac app (arm64), the unpacked Windows app, the installed Windows app on x64 and arm64
runners (the installer run silently with `/S`, then uninstalled), and the installed `.deb` and
the AppImage on x64 and arm64 Linux runners (under `xvfb-run`; the `.deb` also on Wayland, with
weston's headless compositor, where a window that only appears on X11 would be missed).

### Update tests

`.github/workflows/update-test.yml` proves that an installed app updates itself, on Windows (x64 and
arm64) and Linux (x64). It runs in every release (the draft waits for it), on pull requests that
change the updater or the packaging, and by hand. Each job packages this commit twice, as its own
version and as the next one, with `LYDIE_UPDATE_URL` set to a server on the runner, installs the
old one and runs `apps/desktop/scripts/update-test.ts`:

- NSIS and AppImage: a damaged update is refused (sha512); an update is downloaded as a difference
  (range requests) and installed on quit; without ranges it is downloaded in full, and "Restart to
  update" leaves the new version running (not on Windows arm64, whose runner installs slowly). Afterwards the installed app says which version it is
  and opens the folder the old one had open.
- `.deb`: the app offers the new version and downloads nothing; the new `.deb` installed by hand
  keeps everything.

`LYDIE_MEASURE_UPDATE=quit` (or `restart`) makes the app quit (or restart into the update) when its
background check is done. It cannot change where updates come from: that is fixed when the app is
packaged.

### Homebrew

`brew install --cask lydiehq/tap/lydie` installs the Mac app from
[lydiehq/homebrew-tap](https://github.com/lydiehq/homebrew-tap). A workflow there checks this
repository's releases every hour and moves `Casks/lydie.rb` to the newest published release with
signed dmgs, from the sha256 digests GitHub keeps for them; nothing here pushes to it. Installed
copies update themselves (`auto_updates true`). `brew audit` rejects a GitHub prerelease in the official `homebrew/cask`
(only a short allowlist is exempt), so Lydie goes there once a stable release is out.

## Signing and notarisation (macOS)

Without secrets the app is ad-hoc signed, every file ends in `-unsigned` and the release's notes
tell people how to open it. macOS quarantines such a download (Privacy & Security → "Open
Anyway", or for "Lydie is damaged and can't be opened",
`xattr -dr com.apple.quarantine /Applications/Lydie.app`) and the updater cannot install it (see
below). Set these secrets in the `release` environment (Settings → Environments → `release`,
with a deployment tag rule for `v*` and a required reviewer) to sign and notarise. Only tag builds
run in that environment, so a dry run is unsigned. The values reach the job only in the Package
step, after install and build, and the key file is deleted when that step ends.

| Secret             | Value                                                                                |
| ------------------ | ------------------------------------------------------------------------------------ |
| `CSC_LINK`         | The Developer ID Application certificate with its private key, as base64 of a `.p12` |
| `CSC_KEY_PASSWORD` | The `.p12` password                                                                  |
| `APPLE_API_KEY`    | Contents of the App Store Connect API key file (`AuthKey_XXXX.p8`)                   |
| `APPLE_API_KEY_ID` | The key's ID                                                                         |
| `APPLE_API_ISSUER` | The issuer ID (App Store Connect → Users and Access → Integrations)                  |

- Certificate: in the Apple Developer account, Certificates → "+" → Developer ID Application.
  Install it, export it with its key from Keychain Access as `.p12`, then
  `base64 -i cert.p12 | pbcopy`.
- API key: App Store Connect → Users and Access → Integrations → App Store Connect API → a team
  key with the Developer role.

With `CSC_LINK` set, all three `APPLE_API_*` secrets are required: the build fails rather than
ship a signed app that is not notarised. Signed builds use the hardened runtime with
`apps/desktop/build/entitlements.mac.plist` (JIT only; library validation stays on because every
native module is signed with the same certificate). The check step verifies the Developer ID
signature, the hardened runtime, Gatekeeper (`spctl`) and the stapled ticket.

## Signing on Windows

The Windows job signs through [SignPath Foundation](https://signpath.org), which signs open source
projects for free with its own certificate: Windows names "SignPath Foundation" as the publisher.
The policy it requires is under "Code signing policy" in `README.md` and at lydie.co/code-signing.

A tag's build is signed once the repository has the SignPath variables (`SIGNPATH_ORGANIZATION_ID`,
`SIGNPATH_PROJECT_SLUG`, `SIGNPATH_POLICY_SLUG`) and the secret `SIGNPATH_API_TOKEN`. Without them,
and on dry runs, it is unsigned: SmartScreen warns about the installer ("Windows protected your
PC": **More info** → **Run anyway**), the names end in `-unsigned`, and the release notes say so.

How a signed build goes:

1. electron-builder packages both arches as before (the installers it makes are discarded: only
   that run writes `app-update.yml` into the app).
2. Both `Lydie.exe` are uploaded as an artifact and sent to SignPath (artifact configuration
   `app`, `apps/desktop/build/signpath/app.xml`). The job waits until the request is approved in
   SignPath, then puts the signed files back.
3. electron-builder builds each arch's installer from the signed app (`--prepackaged`).
4. The installers go to SignPath the same way (`installers`,
   `apps/desktop/build/signpath/installers.xml`).
5. `scripts/win-channel-file.ts` writes `alpha.yml` and the blockmaps from the signed installers,
   and `check-release.ts --signed` checks each signature: valid, timestamped and by the publisher
   in `app-update.yml`.

So every release needs two approvals in SignPath, a few minutes apart. Each waits up to two hours.
The uninstaller inside the installer, Electron's DLLs and the native modules stay unsigned.

Setting it up, once SignPath has accepted the project:

- In SignPath: link the predefined trusted build system "GitHub.com" to the project, add the
  artifact configurations `app` and `installers` from the two files above, and keep the signing
  policy's manual approval. Optionally add `github-build-policies` with
  `runners: { required_github_hosted: true }`.
- Install the [SignPath GitHub App](https://github.com/apps/signpath) on `lydiehq/lydie`.
- In the repository's settings: the three variables and the secret (an API token of a SignPath CI
  user with the submitter role).
- Tag a release. If the first request fails on the files' metadata, compare the artifact
  configurations with `(Get-Item <file>).VersionInfo` on the unsigned files: `Lydie.exe` carries
  the version as `major.minor.patch.0`, the installers the full version.
- After the first signed release is published, set `WINDOWS_SIGNED` on the site.

A signed build writes the publisher into `app-update.yml` (`win.signtoolOptions.publisherName` in
`electron-builder.config.ts`), and the updater installs only updates signed by it:

- An unsigned build has none, so it checks only the sha512 in the channel file. Installed unsigned
  copies therefore update to the first signed release as to any other (in full, because the file
  name changes), and check signatures from then on.
- A signed build refuses an unsigned update, so after the first signed release every later one on
  that channel must be signed by the same publisher.

Until the certificate has built up reputation, SmartScreen may still warn.

Linux packages are not signed.

## Update channels

The channel is the version's first prerelease identifier: `2.0.0-alpha.1` is on `alpha`, `2.0.0`
on `latest`.

- A build writes only its own channel's files: `alpha-mac.yml`, `alpha.yml` (Windows),
  `alpha-linux.yml` and `alpha-linux-arm64.yml` for an alpha; `latest-mac.yml`, `latest.yml`, …
  for a release (`channelFileName` in `apps/desktop/src/main/update-feed.ts`).
- The packaged app's `app-update.yml` names the GitHub repository the release was built in. On each
  check the app picks the release (`apps/desktop/src/main/update-feed.ts`):
  - on a prerelease channel, the highest newer version on the same channel in the repository's
    releases feed (`/releases.atom`, the newest 10 entries, prereleases included) that has the
    platform's channel file. The feed lists tags without a published release too, and those are
    skipped. Builds up to 2.0.0-alpha.5 do not skip them: their update check fails with a 404 from
    the moment a tag is pushed until its release is published;
  - on `latest`, GitHub's latest release (`/releases/latest`, never a prerelease).

  So alpha users stay on alpha: a stable or beta release never reaches them, and stable users
  never get an alpha. Moving a user between channels means installing that build by hand.

- One release serves every OS: each reads its own channel file from the release it resolved, so a
  release must carry all of them (the workflow fails without them).
- Draft releases are invisible to the updater; deleting a published release takes it out again.
- If more than 10 releases of other channels follow the last alpha, alpha users see no update.

## Testing an update locally

`LYDIE_UPDATE_URL` replaces the GitHub feed with a generic one (a folder with the channel file and
the zips). The same works on Windows (`--win nsis --x64`, the installer instead of the zip) and
Linux (`--linux AppImage --x64`), where "Update tests" above does it on every change.

```bash
cd apps/desktop
# The old version, pointed at a local feed.
bun run build
LYDIE_UPDATE_URL=http://127.0.0.1:8765/ bunx electron-builder --config electron-builder.config.ts \
  --mac zip --arm64 --publish never
mkdir -p /tmp/lydie-old && cp -R dist/mac-arm64/Lydie.app /tmp/lydie-old/Lydie.app
# The new version, built into the feed folder.
LYDIE_UPDATE_URL=http://127.0.0.1:8765/ bunx electron-builder --config electron-builder.config.ts \
  --mac zip --arm64 --publish never -c.extraMetadata.version=2.0.0-alpha.99 -c.directories.output=/tmp/lydie-feed
python3 -m http.server 8765 -d /tmp/lydie-feed
LYDIE_USER_DATA=/tmp/lydie-profile /tmp/lydie-old/Lydie.app/Contents/MacOS/Lydie
```

A packaged app checks 30 seconds after launch and every 4 hours, downloads an update in the
background and installs it when it quits (`src/main/updater.ts`). Once it is downloaded, the
sidebar footer shows "Restart to update" (the changelog plugin), and Settings → About has the
update state, "Check for updates" and the same restart. electron-updater logs to stdout, so start
the app from a terminal to follow it.

An unsigned macOS build cannot update in place: Squirrel.Mac installs only an update whose
signature satisfies the running app's designated requirement, and an ad-hoc signature's
requirement is its exact code hash. So such a build only checks. electron-builder writes
`lydie.signed` into the packaged `package.json` (`check-release.ts` verifies it), and without it
the updater neither downloads nor installs: the footer says "Update available" and links to the
release page, to install it by hand. To try the restart flow locally, the build has to be signed
with a Developer ID.
