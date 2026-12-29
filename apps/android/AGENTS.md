# AGENTS.md - apps/android

The Android app: Jetpack Compose over the shared TypeScript core, which runs in Hermes. Licence: AGPL-3.0-only.
The iPhone app (`apps/ios`) is its model: what goes into Swift and what never does (`apps/ios/AGENTS.md`) holds for
Kotlin too. Building, and why this engine and this SQLite: `README.md`.

## Layout

```
gradle/libs.versions.toml   every version, none of them open
contracts/                  the Kotlin generated from packages/contract, compiled where it is; a test over every recording
core-host/                  the host: the core's thread, SQLite, network, files, and Hermes by a binding in C++
                            (`src/main/cpp`). No Android in it, so that its tests run on a computer
plume/                      the editor's engine from Kotlin: `PlumeEngine` (a page, as the iPhone's Engine.swift), the protocol's
                            types, and what a view holds after its own edit (`edited`). No view yet: what one must do is in
                            packages/plume/native/ANDROID.md
hermes.ts                   fetches Hermes for this computer, builds the binding for it, compiles scripts to bytecode
app/                        what only Android has: the activity, the Keystore, the app's folders
cases.ts                    the recordings with the State after each step, for the test in contracts/
```

The scripts are the iPhone's (`apps/ios/bundle.ts`, `apps/ios/js`): a change there is a change here. Android has no
JavaScript of its own; what it lacks is made in Kotlin, or in `globals.ts` for both.

## Rules

- No Android type in `core-host`. What it needs of the system is an argument (`SecretStore`, `Folders`, `Core.provide`).
- What each function of `__host` must do is in `apps/ios/js/host.ts`. Where Android does it otherwise is in "Differences".
- The editor has a Hermes of its own on the main thread, and shares only messages with the core's, as on the iPhone.
- The host knows only `ScriptEngine`; `Hermes` is the one place that knows the engine. Its version is in
  `gradle/libs.versions.toml` and in `hermes.ts`, and is the same in both: bytecode runs only on the release it was made for.
- The binding holds no value of a script after a call, and lets no C++ exception into Java nor a Java one into the script but
  as an error of its own.
- Never change the generated Kotlin or a contract to please the compiler. Report it.
- A new dependency has an exact version, and its checksum in `gradle/verification-metadata.xml` (`README.md`, "Dependencies").

## Differences from the iPhone's host

- **Secrets**: the Keystore keeps keys and no values, so each secret is a file encrypted with one of them.
- **Backups**: Android decides per app, so `file.excludeFromBackup` does nothing and the manifest keeps all of it out.
- **Files**: a written file is flushed to the disk before it takes its place, since a rename can outlive its contents.
- **Shared folder**: an ordinary folder. What other apps share comes to this app itself, not to an extension.
- **WebSocket**: OkHttp queues at most 16 MB to send and closes the socket beyond that.
- **Status text**: what the server wrote, which HTTP/2 does not have; iOS makes one up from the code.
- **Background sync**: nothing yet. It is WorkManager's here, and calls the core's `foreground` as iOS does.

## Checks

- `:contracts:test`: every recording is read into the generated types and written again as it was, null and left out being
  the same, and patches applied by `ScreenSupport.kt` give the States that TypeScript's give. As `bun run screens:swift`.
- `:core-host:test`: `HostSuiteTest` (`packages/runtime/conformance/host`, on the bytecode that ships and on its source), `ConformanceTest` (what every operation does, over
  this SQLite) and `CoreTest` (the core as the app calls it: text both ways, refusals, a newer database, stopping).
- `:plume:test`: every recording of the editor replayed without a view, once as typed and once with each word composed as
  Android's keyboards do; plume-yjs's suite for shared pages (`js/shared-suite.ts`: Bun runs it and asks a JVM); and who is told
  of what in a shared page.
- `:core-host:speed`: from nothing to a first answer, and the core's own measures.

The tests run Hermes' own build of the same release for this computer. What only a phone shows is still open: Android's build,
its `Intl`, which is written in Java there, its speed, the Keystore, and the network under Android's rules.
