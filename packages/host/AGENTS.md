# AGENTS.md - @lydie/host

What a native app needs above the core packages and below its screens, the same for every platform:
the workspace of a device, images and photos, and what the screens' drivers are given. No UI and no
platform: the app passes its files, keychain and system sheets in. The iOS app runs it in
JavaScriptCore; `apps/mobile` re-exports it until it goes. Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `runtime`, `store`, `sync`, `markdown`, `plume`, `plume-lydie`, `plume-yjs`; `@lydie/editor`
in tests only. `scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- No `node:`, React Native or Expo module in `src/`. What a platform does is a type here and an argument.
- What a screen shows is a driver in `@lydie/contract/screens`. This package gives it its ports.
- A rule the app must not forget (what happens at sign-out, on coming to the foreground, on leaving a
  page) is a function here with a test, which the app calls. It is not left to a view.
- Files are written by the names the released apps use: databases, keychain items, layouts. Do not rename them.

## Tests

`bun --filter=@lydie/host run test`, on the store's Node driver.
