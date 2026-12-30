# AGENTS.md - apps/android

The Android app: Jetpack Compose over the shared TypeScript core, which runs in Hermes. Licence: AGPL-3.0-only.
The iPhone app (`apps/ios`) is its model: what goes into Swift and what never does (`apps/ios/AGENTS.md`) holds for
Kotlin too. Building, and why this engine and this SQLite: `README.md`.

## Layout

```
gradle/libs.versions.toml   every version, none of them open
contracts/                  the Kotlin generated from packages/contract, compiled where it is; a test over every recording
core-host/                  the host (`src/testFixtures`: a core for the tests of others too): the core's thread, SQLite, network, files, and Hermes by a binding in C++
                            (`src/main/cpp`). No Android in it, so that its tests run on a computer
plume/                      the editor's engine from Kotlin: `PlumeEngine` (a page, as the iPhone's Engine.swift), the protocol's
                            types, and what a view holds after its own edit (`edited`) and an update (`applied`). No view that
                            edits yet: what one must do is in packages/plume/native/ANDROID.md
ui/                         the app but for the system: `shell/` (the core's screens, places, sheets, questions, the toast, what a
                            row offers), `screens/`, `parts/`, `logic/` (what a view works out for itself, without Compose, as
                            the iPhone's `LydieLogic`; `LogicTest`), `share/` (what other apps share, for `ShareActivity`), and `design/Tokens.kt` with the icon font, which
                            `bun run design` writes
hermes.ts                   fetches Hermes for this computer, builds the binding for it, compiles scripts to bytecode
app/                        what only a phone has: the activity, the Keystore, the app's folders
internal.ts                 signs a build for one's own phone (README.md)
KNOWN.md                    what only a phone can show, to tick off with an APK in hand
check-shipped.ts            whether an APK is fit to ship: its addresses, scripts, permissions, and no path of the machine it was built on
cases.ts                    the recordings with the State after each step, for the test in contracts/
```

The scripts are the iPhone's (`apps/ios/bundle.ts`, `apps/ios/js`): a change there is a change here. Android has no
JavaScript of its own; what it lacks is made in Kotlin, or in `globals.ts` for both.

## Rules

- No Android type in `core-host`. What it needs of the system is an argument (`SecretStore`, `Folders`, `Core.provide`).
- What each function of `__host` must do is in `apps/ios/js/host.ts`. Where Android does it otherwise is in "Differences".
- The editor has a Hermes of its own, and shares only messages with the core's, as on the iPhone. Today it only reads, on a thread
  of its own (`PageTexts`); the text view that will edit needs its answers on the main thread.
- The host knows only `ScriptEngine`; `Hermes` is the one place that knows the engine. Its version is in
  `gradle/libs.versions.toml` and in `hermes.ts`, and is the same in both: bytecode runs only on the release it was made for.
- The binding holds no value of a script after a call, and lets no C++ exception into Java nor a Java one into the script but
  as an error of its own.
- Never change the generated Kotlin or a contract to please the compiler. Report it.
- A new dependency has an exact version, and its checksum in `gradle/verification-metadata.xml` (`README.md`, "Dependencies").

## Building a screen

A screen is only Compose over the generated State, Action and Effect. What a page may do, what a message says and the order of a
list are State: if State lacks it, change the contract.

1. `ui/…/screens/<name>/`: a `Contract` with the generated types, and a `ScreenView` with the composables and a
   `when (effect)` without an `else`, which the compiler then holds complete.
2. Its line in `View` in `shell/Routes.kt`, in place of `Unbuilt`. A listed page is in `Swipes`, with a `PageMenu` under a hold.
3. A `Reading` in `ui/src/test/…/Readings.kt`: what a finger does for each Action, what each Effect opens, what the
   accessibility tree must show. `RecordingsTest` then plays every recording of the contract.
4. `scripts/screens/uis.ts`: the ledger must have no gap without a reason.

- Android's own control comes first: Material 3, the system's back, a menu under a hold. Colours are `Ink` and `MaterialTheme`,
  sizes `RowSize`, also where Material's own are larger. No capitals, no settings of its own.
- `testTag` is the id the iPhone's screen has for the same thing.
- A screen is open for as long as its place is in the shell, drawn or not. A place that goes while a toast or a question shows
  keeps its screens until that has gone, so that its Undo is answered.
- What is typed in a sign-in is `remember`ed and never saved: Android writes to its disk what is saved.
- A sign-in in the browser (`WebSignIn`) is a Custom Tab that comes back by `lydie://auth/callback`, a link any app can ask for. What
  is in it is worth nothing without the PKCE verifier, which stays in the core. One that nobody waits for opens nothing.
- A list has no `animateItem` until a phone shows that its rows are drawn: in Robolectric they often are not.
- Compose ends an app that uses a key twice in a list, and State can have a page twice for a moment, while it is being moved.
- A long list has only the rows near the screen in State. `ListItems` finds a place without an object for each row, and `RowSlots`
  lets each row watch itself, so that a tick draws one row. `LongListTest` holds that.
- A sheet is raised over the page, so a row has no ground of its own but where it slides over something (`Swipes`).
- `stable.conf` tells Compose that the generated types are compared by what they say. Without it every row is drawn with every patch.

## A page's text

It is only to be read yet. Rules 1 to 3 of `apps/ios/AGENTS.md`, "The page's text", hold for a reader too:

- `PageText` is the relay's replica and opens it with `editable: false`, whatever the person may do with the page. Its answers carry
  no Yjs and no awareness update: reading alone can change the engine's copy, and that must reach nobody.
- No text is shown, nor that there is none, before the core says `shown`.
- `partsOf` makes the entries of the lazy list from the engine's blocks: a block each, and of a table each row. A callout or a quote
  is drawn in pieces, by where each begins and ends (`Frame`).
- A commented passage is a decoration of the engine's, set again when text comes that it was missing in. The core is told which
  passages are gone (`placeComments`).
- A block is selected by itself: a selection over a lazy list loses what has scrolled away, and a copy would lack it unsaid.
- The document has no sizes of images. They are read some blocks ahead (`LoadsAhead`), and the place of one that is on screen
  already keeps its size while the image comes, so nothing below it moves.

## What other apps share

`ShareActivity` writes it into the queue of the shared folder, whole and then renamed, and starts no core: the core empties the queue
when Lydie is in front (`packages/host/src/capture-queue.ts`). It takes `content:` addresses of other apps only. With any other, an app
could have Lydie read its own files for it.

## Differences from the iPhone's host

- **Secrets**: the Keystore keeps keys and no values, so each secret is a file encrypted with one of them.
- **Backups**: Android decides per app, so `file.excludeFromBackup` does nothing and the manifest keeps all of it out.
- **Files**: a written file is flushed to the disk before it takes its place, since a rename can outlive its contents.
- **Shared folder**: an ordinary folder, since what other apps share comes to this app itself and not to an extension.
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
- `:ui:testDebugUnitTest`, in Robolectric, which is Android's own framework on a computer: `RecordingsTest` plays every recording
  of the contracts, by touches and by what a screen reader does; `AppTest` is the app over the core that ships,
  also signing in; `TreeDropTest` and `PageIconTest` need no Android. `PicturesTest` draws the screens into the folder
  `-Plydie.pictures` names, and fails when something the tree has is not drawn. `-Plydie.only=home` plays only those recordings.
  `LongListTest` says what each step in a long collection draws; `-Plydie.rows=9999` makes it that long.
  `PageTextTest` draws the last document of each of the editor's recordings and holds what is read of it against the blocks, and
  scrolls through 5,000 of them.
- `:core-host:speed`: from nothing to a first answer, and the core's own measures.

The tests run Hermes' own build of the same release for this computer. What only a phone shows is still open: Android's build,
its `Intl`, which is written in Java there, its speed, the Keystore, and the network under Android's rules.
