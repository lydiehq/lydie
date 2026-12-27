# Putting the app on a phone

How to run the iOS app on a real iPhone and how to make a TestFlight build, for this repository as
it is. "Checked" marks what was confirmed on the development machine on 20 December 2026; the
rest is unchecked and says so.

## What is there

- Bundle identifiers: `co.lydie.app` (the app) and `co.lydie.app.dev` ("Lydie Dev",
  `APP_VARIANT=development`, `app.config.js`). Version `0.1.0` (`app.json`). `eas.json` keeps the
  build number on EAS (`appVersionSource: "remote"`, `autoIncrement` in `production`).
- `ITSAppUsesNonExemptEncryption: false` is set, so App Store Connect asks no export question.
- Config plugins: `with-sqlite-fts5`, `with-scene-lifecycle` (apps built with the iOS 27 SDK must
  use scenes or UIKit stops them at launch; remove it with Expo SDK 58) and `with-plume-kit` (adds
  the PlumeKit pod from `packages/plume/native/ios`).
- `eas-build-post-install` (`package.json`) builds the editor's page. Plume's engine bundle is
  built by its podspec during `pod install`: EAS runs the post-install hook after `pod install`,
  which is too late for a pod's resources. Neither is committed. Locally, `bun run build:editor` and `bun run build:plume` do the same.
  The engine bundle draws tables as grids; a build that has to fall back to tables as one object,
  edited in a sheet, adds `--define PLUME_TABLES='"object"'` to `build:plume`.
- The native editor is off unless the bundle is built with `EXPO_PUBLIC_PLUME=1`.
  `EXPO_PUBLIC_PLUME_PROBE=1` runs the end-to-end probe at launch (`src/editor/plume-probe.ts`),
  `EXPO_PUBLIC_PLUME_PROBE=long` its timing of a long page. Both are for development builds only:
  they create pages (titled "Untitled" and "Roadmap") in the local workspace.
- Checked on this machine:
  - Xcode 27.2 (27B52).
  - `eas-cli` 21.4.0, logged in as `larssalling`, owner of that account and a developer in
    `numina-technologies`.
  - An iPhone paired with this Mac: "Lars - iPhone", iPhone17,1, iOS 27.2.1, UDID
    `00008140-001E110614F1801C`. `devicectl` lists it as available; `xctrace` listed it
    offline at the time.
  - **No code-signing identity** (`security find-identity -v -p codesigning`: 0), no
    provisioning profiles, and no Apple account in Xcode.

## (a) The development build on a connected iPhone

Once, on the Mac:

1. Add the Apple account that belongs to the team in Xcode → Settings → Accounts. Then pick
   the team in the generated project, or pass `DEVELOPMENT_TEAM` as below. A free Apple ID
   gives a personal team, whose builds expire after 7 days. Unchecked: whether a paid Developer
   Program membership exists.
2. On the iPhone: turn on Settings → Privacy & Security → Developer Mode (unchecked), and trust
   the Mac when it asks.
3. Generate the native project with the development variant, if `ios/` is not there yet:
   `APP_VARIANT=development bunx expo prebuild --platform ios`, then `pod install` in `ios/`.
   Do not use `--clean` on a project you have changed by hand.

Then, from `apps/mobile`, a Release build: the JavaScript is embedded, so no Metro is needed.

```sh
bun run build:editor && bun run build:plume
cd ios
APP_VARIANT=development EXPO_PUBLIC_PLUME=1 xcodebuild \
  -workspace LydieDev.xcworkspace -scheme LydieDev -configuration Release \
  -destination "id=00008140-001E110614F1801C" \
  -derivedDataPath "$HOME/Library/Caches/plume-mobile-device" \
  -allowProvisioningUpdates DEVELOPMENT_TEAM=<team id> build
xcrun devicectl device install app --device 00008140-001E110614F1801C \
  "$HOME/Library/Caches/plume-mobile-device/Build/Products/Release-iphoneos/LydieDev.app"
xcrun devicectl device process launch --device 00008140-001E110614F1801C co.lydie.app.dev
```

`-allowProvisioningUpdates` lets Xcode register the device and make the profile, with the
account from step 1. For a Debug build against Metro instead, run
`EXPO_PUBLIC_PLUME=1 bun run dev` (Metro inlines `EXPO_PUBLIC_*` when it bundles), build the
`Debug` configuration the same way, and open the app on the phone. The phone must reach the
Mac's Metro over the same network.

`bunx expo run:ios --device` does the build and install in one command, but asks for the team
interactively.

## (b) A TestFlight build with EAS

Once:

1. An Apple Developer Program membership for the team that publishes Lydie (unchecked).
2. Link the project to EAS: `eas init` in `apps/mobile`. It writes `extra.eas.projectId` (and
   `owner`, if the project belongs to an organisation) into the config. Neither is there today.
3. An App Store Connect app for `co.lydie.app`, made in App Store Connect or by the first
   `eas submit`, which asks for the Apple account. Note its Apple ID (`ascAppId`) for
   `eas.json`.
4. Credentials: on the first `eas build`, EAS asks for the Apple account and makes the bundle
   identifier, the distribution certificate and the provisioning profile, kept on EAS.

Decide whether TestFlight builds get the native editor: `production` sets no environment today, so
they use the WebView. To ship the experiment, add it to the profile:

```json
"production": { "autoIncrement": true, "env": { "EXPO_PUBLIC_PLUME": "1" } }
```

Never put `EXPO_PUBLIC_PLUME_PROBE` in a profile.

Then, from `apps/mobile`:

```sh
eas build --platform ios --profile production
eas submit --platform ios --latest
```

The build runs `eas-build-post-install` after installing dependencies. EAS uploads the git
repository that contains `apps/mobile`, so `packages/plume/native/ios`, which `with-plume-kit`
points at, goes with it; `bun.lock` at the root makes EAS install with Bun (unchecked on EAS).
`development` (internal distribution, development client) installs on registered devices only:
`eas device:create` first.

## (c) What is missing today

- **An Apple signing identity on this Mac.** There is no account in Xcode, no certificate and no
  profile, so nothing can be built for the phone yet. Whether the team has a paid membership is
  unchecked.
- **The EAS project link.** There is no `extra.eas.projectId` in `app.json` or `app.config.js`.
- **An App Store Connect record** for `co.lydie.app` (unchecked), and a `submit` profile in
  `eas.json` (there is none; `eas submit` asks instead).
- **An EAS build image with Xcode 27.** `eas.json` sets no `image`. The scene-life-cycle plugin
  exists because Expo 57's template does not meet the iOS 27 SDK's rule, so the build needs that
  SDK or an older one. Unchecked: which Xcode EAS's default image has; pin one with
  `"ios": { "image": "..." }` once known.
- **`EXPO_PUBLIC_PLUME` in a profile**, if the native editor should be in TestFlight builds.
- **On the phone:** Developer Mode and trusting the Mac (unchecked).

Before an App Store release (TestFlight's internal testing is not reviewed):

- **Sign in with Apple** (guideline 4.8) and **deleting the account in the app** (5.1.1) are built, and
  need the server's side and the steps below. Neither has run on a device.
- **Where the app is updated.** `EXPO_PUBLIC_LYDIE_UPDATE_URL` in the production profile: the public
  TestFlight link, later the App Store page (https). Without it "Update Lydie" opens the TestFlight app.
- `EXPO_PUBLIC_LYDIE_API_URL` in a profile must be an https address: a release build takes no other and
  then has only the notes on the phone. Never set `EXPO_PUBLIC_CLOUD_PROBE` in one: with it a release
  build also takes a local http address.

Before other people use hosted workspaces in the app:

- **A server that asks for the verifier.** The app sends a PKCE challenge with the start of a Google
  sign-in and the verifier with the one-time token. It protects only once the server refuses a token
  whose sign-in had a challenge without its verifier. An https callback (Associated Domains) would
  also keep the token from an app that claims the scheme.
- **Hosted notes out of device backups**: `excludeFromBackup` in the native module (`AGENTS.md`).
- **A minimum version for the phone** on the server. The app names itself (`Lydie-Client: mobile/<version>`)
  and, refused as too old, says so with a button to update; unsent changes and local notes stay. The
  version is `expo.version` in `app.json`: raise it with a release, or a floor cannot tell builds apart.

## (d) Sign in with Apple, once

In the Apple developer portal, by an admin of the team:

1. Identifiers → `co.lydie.app` → turn on "Sign in with Apple" as a primary App ID; the same for
   `co.lydie.app.dev` if the development build should have it (group it with `co.lydie.app`). EAS
   turns it on by itself when it manages the credentials. Profiles made before must be made again.
2. Keys → a new key with "Sign in with Apple" for `co.lydie.app`. The server needs the `.p8` file (one
   download only), the key's id and the team id, to exchange authorization codes and to revoke
   Apple's grant when an account is deleted. The app needs none of them; never put them here.
3. The server accepts identity tokens whose audience is the bundle identifier (`co.lydie.app`, and
   `co.lydie.app.dev` only on a development server).
4. A Services ID only for signing in with Apple on the web, which the phone does not use.
5. Services → Sign in with Apple for Email Communication: register the domain Lydie sends from, or
   mail to people who hid their address does not arrive.

Then on a device: a first sign-in (Apple gives the name and address that once), a second, closing the
sheet, an address that already has a Google account, deleting the account, and that Lydie is gone from
Settings → Apple Account → Sign in with Apple. To get the name again, remove Lydie there first.

## (e) The share extension and the widgets, once

Two more bundles are inside the app: `co.lydie.app.share` and `co.lydie.app.widget`. They and the app share
the App Group `group.co.lydie.app` (the development build has the same under `co.lydie.app.dev`). `ios/` is
generated on EAS, so nothing in Xcode has to be set up. The config tells EAS about the bundles
(`extra.eas.build.experimental.ios.appExtensions`, filled in by `@bacons/apple-targets`).

1. In `apps/mobile`, run the next build yourself, in a terminal and without `--non-interactive`:
   `eas build --platform ios --profile production`.
2. Answer yes to signing in to the Apple account, as Account Holder or Admin of the team, with the Apple
   Account and its password. With an App Store Connect API key EAS does not make or link App Groups.
3. Let EAS make a provisioning profile for each of the three bundles, and reuse the distribution
   certificate there is. It registers the two identifiers, turns on App Groups for all three, makes the
   group and links it. The app's present profile lacks App Groups, so it needs a new one too.
4. Later builds need none of this. A build profile with another bundle identifier (`development`), or
   another distribution (`preview`), asks the same once.

If signing fails over App Groups, do by hand at developer.apple.com → Certificates, Identifiers & Profiles:
Identifiers → App Groups → "+" → `group.co.lydie.app`; then, for each of `co.lydie.app`,
`co.lydie.app.share` and `co.lydie.app.widget`, Identifiers → App Groups → Configure → choose the group →
Save. Remove the three provisioning profiles with `eas credentials` and build again.

App Store Connect needs nothing new: extensions have no record of their own.

Checked: both variants generate a project with the three targets, their identifiers and entitlements, and
the extensions' Swift type-checks against the iOS 27.2 SDK. Unchecked until a build is on a phone: signing,
that EAS gives the extensions the app's build number, and everything below.

- Share a Safari page, selected text, a photo (HEIC), a screenshot from its editor, a PDF from Files and
  several photos; to the phone and to a hosted workspace; offline; signed out.
- "New note" and "Search" on the icon, with the app closed and open.
- Both widgets in light, dark and tinted, the Lock Screen button, and a page opened from each.
