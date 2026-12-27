# Lydie for iOS and Android

A React Native app (Expo SDK 57, Expo Router) with native screens over the same TypeScript core as the
web and desktop apps. Rules and layout: `AGENTS.md`.

## Set up

Install from the root of the install, never in this folder (`bun install`). You need Xcode and
CocoaPods for iOS, Android Studio for Android, and several GB of free disk space for a first iOS build
(Pods, build products, the simulator, and the swap a parallel compile can need).

The app uses a development build, not Expo Go: it has native code Expo Go lacks (SQLite with
PowerSync's extension). `ios/` and `android/` are generated from `app.json`, `app.config.js` and
`plugins/` and are not committed.

```bash
bun run install:ios:simulator   # generate ios/, compile and install "Lydie Dev"
bun run dev                     # Metro; open the installed app, or `bun run ios`
```

Repeat the first after a change to native dependencies, `app.json`, `app.config.js` or `plugins/`.
TypeScript changes only need Metro.

The development build is "Lydie Dev" (`co.lydie.app.dev`, `lydie-dev://`) and can be installed beside
the released app (`co.lydie.app`, `lydie://`). `APP_VARIANT=development` selects it.

## Hosted workspaces

A bundle with `EXPO_PUBLIC_LYDIE_API_URL` can sign in and open hosted workspaces. Without it the app has
only the notes on the phone.

```bash
EXPO_PUBLIC_LYDIE_API_URL=http://localhost:4100 bun run dev   # a hosted core on this computer
```

`EXPO_PUBLIC_LYDIE_WEB_URL` is the address of the web app of the same core
(`http://localhost:3000`). The API does not tell it, so without the setting a page's menu has no
"Copy link".

`EXPO_PUBLIC_LYDIE_UPDATE_URL` (https) is where "Update Lydie" goes when the server refuses this
version as too old; without it, the TestFlight app.

Signing in is by password, Google or Apple (iOS). Apple needs a build with its entitlement and a server
that knows it (`RELEASE.md`); on another server the button goes away after the first try. An account is
deleted under Workspaces → "Delete account…", which needs a connection.

An http address works only in a development build (or with the cloud probe on), and only on a local
network. The simulator reaches `localhost`. A phone needs the computer's address on the network, also in the
sync and collaboration addresses the core hands out.

## The editor's page

The editor runs in a WebView from one built file, `editor-web/dist/editor.html` (not committed).
Metro needs it, so `dev`, `ios`, `android`, `install:ios:simulator`, `export:ios` and EAS builds
(`eas-build-post-install`) build it first. While Metro runs, `bun run build:editor` updates it.

## Check

```bash
bun run typecheck
bun run test            # the core's composition on the Node driver, the editor's page and protocol
bun run test:live       # sign-in and sync against a hosted core on this computer; skipped without one
bun run test:e2e:editor # the editor's page in desktop browsers
bun run export:ios      # the production Hermes bundle, into dist/
```
