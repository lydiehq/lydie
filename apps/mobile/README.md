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

## The editor's page

The editor runs in a WebView from one built file, `editor-web/dist/editor.html` (not committed).
Metro needs it, so `dev`, `ios`, `android`, `install:ios:simulator`, `export:ios` and EAS builds
(`eas-build-post-install`) build it first. While Metro runs, `bun run build:editor` updates it.

## Check

```bash
bun run typecheck
bun run test            # the core's composition on the Node driver, the editor's page and protocol
bun run test:e2e:editor # the editor's page in desktop browsers
bun run export:ios      # the production Hermes bundle, into dist/
```
