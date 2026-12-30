# The Android app

Lydie's TypeScript core in Hermes, from Kotlin, and one empty activity in Jetpack Compose. No screens yet. How it
is made: `AGENTS.md`.

## The tools

No Android Studio and no emulator. Needs Bun (`bun install` at the repository's root), a C++ compiler, a JDK 21 (`JAVA_HOME`)
and five parts of the Android SDK:

- JDK 21 (Temurin): the newest long-term release that Gradle 9.9 and the Android plugin both run on. From Adoptium's
  archive unpacked into `~/Library/Java/JavaVirtualMachines`, where macOS finds it, rather than Homebrew's cask, which is
  an installer that asks for an administrator.
- `platform-tools`, `platforms/android-37.2`, `build-tools/37.0.0`, `ndk/30.0.16248370` and `cmake/4.1.2` in
  `~/Library/Android/sdk`. `sdkmanager` of today's
  command-line tools downloads another tool before it does anything; the archives named in
  `https://dl.google.com/android/repository/repository2-3.xml` with their checksums do without it.

`local.properties` says where the SDK is: `sdk.dir=…`. Gradle comes by itself, checked against
`gradle/wrapper/gradle-wrapper.properties`; the wrapper's jar is the one of 9.9.4, SHA-256
`621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8`, as gradle.org publishes it.

```sh
export GRADLE_USER_HOME=~/Library/Caches/lydie-android/gradle   # everything it downloads, to delete at once
../../scripts/heavy.sh ./gradlew --no-daemon test                # the contracts, the host, the core
../../scripts/heavy.sh ./gradlew --no-daemon :app:assembleDebug
../../scripts/heavy.sh ./gradlew --no-daemon :core-host:speed
../../scripts/heavy.sh ./gradlew --no-daemon :plume:keystroke     # what a letter costs; "The editor's engine" has it with Rust
```

## Devices

Android 9 (API 28) and later: 97.0% of devices in Google's numbers of October 2026
(`dl.google.com/android/studio/metadata/distributions.json`). API 26 would add 2.0%, 29 would lose 3.1%. No library here
asks for more than 24. arm64, and x86_64 for the emulator.

## The engine

Hermes 260318099.0.9, behind `ScriptEngine`. For Android it is `com.facebook.hermes:hermes-android` of Maven Central. For the
tests `hermes.ts` takes the same release, checked by SHA-256: on a Mac Meta's build (`hermes-ios` of Maven Central has one for
macOS), on Linux one it makes from the source. JSI's source and headers are of that source
too. The app ships its scripts as bytecode only.

The host asks little of an engine: functions of ours that a script calls and that answer at once (`sha256`, `encodeUtf8`), and
a start that nobody waits for. SQL is asked for and answered later, so a statement is two crossings: an operation with what
it sets off is 12 to 40 statements, opening a workspace 81. Compared in December 2026:

|                            | Hermes 260318099.0.9                         | QuickJS (`quickjs-kt` 1.1.5)          | JavaScriptCore (`jsc-android-intl` 2026004.0.1) |
| -------------------------- | -------------------------------------------- | ------------------------------------- | ----------------------------------------------- |
| Runs the core, on the JVM  | Host suite 66 of 66, core 254 of 254         | 64 of 66 (no `Intl`), core 254 of 254 | Not run. It is WebKitGTK 2.26, of 2019          |
| In the APK, arm64          | 4.6 MB with our binding, release libraries   | 1.0 MB (0.4)                          | 21.5 MB (7.5)                                   |
| The core as bytecode       | 3.5 MB (1.5)                                 | 5.7 MB (2.0)                          | None: 1.4 MB of source (0.4)                    |
| Ours to write and maintain | The binding in C++ (`src/main/cpp`), the NDK | 70 lines, and `Intl`                  | 225 lines over JNA                              |
| Pages of 16 KB             | Yes                                          | Yes                                   | Yes                                             |
| Licence                    | MIT                                          | Apache 2.0                            | BSD, and WebKit's own                           |
| Last release, and by whom  | 30 November 2026, Meta, for React Native     | 29 December 2026, mostly one person   | 29 November 2024, volunteers                    |

- JavaScriptCore for Android has no class fields, which the core uses; look-behind in regular expressions, which it also uses,
  came to WebKit years later. V8 (Javet) is 26 MB compressed and does not take `\p{L}` without ICU.
- `androidx.javascriptengine` runs in another process, gives every answer as a future and cannot call a function of ours at
  once.
- Hermes has to be told to take async generators and to give each turn of a loop its own `let`: `LANGUAGE` in `hermes.ts` for
  bytecode, `RuntimeConfig` in `hermes.cpp` for source.

### `Intl`

What the core uses, and what Hermes for Android has for it (Java over `android.icu`; read in its code, not yet run on a phone):

| The core                                                                                                | Where                             | Hermes for Android               |
| ------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------- |
| `Collator("en", { numeric, sensitivity: "base" })`                                                      | order of names in a folder        | `PlatformCollatorICU`            |
| `Number.toLocaleString("en-US")`, plain, with fraction digits, with currency                            | numbers of a collection, charts   | `PlatformNumberFormatterICU`     |
| `Date.toLocaleDateString`, "en-US" or the phone's own, day, month, year, weekday, `timeZone: "UTC"`     | calendars, "4 Jan"                | `PlatformDateTimeFormatterICU`   |
| `DateTimeFormat("en-US", { timeZone, hour12: false, … })` in a named zone, `resolvedOptions().timeZone` | days of created and updated times | `PlatformDateTimeFormatterICU`   |
| `String.normalize`, `toLowerCase`                                                                       | file names, links by title        | `java.text.Normalizer`, `String` |

`Intl.Segmenter` is in neither: where a character ends must be the same on every device, so the core has rules of its own
(`contract/src/cut-text.ts`, `plume/src/grapheme.ts`), on the iPhone too. One use does reach another device, on every
platform alike: an export leaves out the order of a folder whose names are in the collator's order already
(`contract/src/folder/plan.ts`), and whoever takes it in sorts by its own.

Hermes for Linux has no format for numbers (`NumberFormatDummy`), so one case of the host suite and the recording `collection-chart` are known to fail there
(`HostSuiteTest`).

## Testing the screens

Robolectric (4.18.1, Android 17) and not Compose's own host for desktops: it runs the Compose that ships for Android, on Android's own
framework, with its back, its windows, its text and its drawing. The desktop's is another build of Compose without those. Hermes, SQLite
and the core are this computer's builds of the same releases, in the same process.

Android itself is a jar of 249 MB from Maven Central, which Gradle fetches and checks like every other (`androidAll`): Robolectric's own
fetching is off.

What it cannot show, so a phone must: TalkBack itself, the keyboards and a password manager, the picture of a page under a back gesture,
whether a menu that opens under a finger leaves the finger to the list (`TreeDrag.kt`), haptics, and how fast any of it is.

## Addresses

A release talks to the servers the iPhone's does, a debug build (`co.lydie.app.dev`, "Lydie Dev") to one on the computer
(`adb reverse tcp:4100 tcp:4100`). Gradle reads both from `apps/ios/project.yml`, so no file here has an address. `bun check-shipped.ts
<apk>` after `:app:assembleRelease` says whether the build has the right ones, and connects to none without TLS.

## A build for one's own phone

`./gradlew :app:assembleRelease -Plydie.internal`, then `bun internal.ts app/build/outputs/apk/release/app-release-unsigned.apk <signed.apk>`:
the release, called `…+internal`, signed with a key that was made on one Mac for only this
(`~/Library/Application Support/lydie-android/internal.jks`; its password is in the keychain, "Lydie Android internal key").

Android updates an app only with a build signed by the same key. Going over to the key of the Play Store means to uninstall this
one first, and with it goes what is only on the phone: the notes of the workspace without an account, and what was not sent yet.

## The editor's engine

Plume's JavaScript in a Hermes of its own, behind `PlumeHost`. The engine in Rust (`packages/plume-rs`) answers the same calls and has
been measured beside it; no app has it, and whether one gets it is decided on a phone. Processor time of the calling thread in ms, on the
JVM of an M3 Mac, 29 December 2026, medians of 160 letters, the lowest and highest of three to four runs (a load of 7 to 32). The
JSON both ways and the way into the engine are in it. A slow phone may take four times as long, which is a guess:

|                                                       | Hermes                                     | Rust                                                                                      |
| ----------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| A letter, page of 100 blocks                          | 0.5 to 0.6                                 | 0.3 to 0.4                                                                                |
| 1,000 blocks                                          | 0.6 to 0.9                                 | 0.3 to 0.4                                                                                |
| 5,000 blocks                                          | 1.1 to 1.8                                 | 0.3 to 0.5                                                                                |
| The same in a shared page, 100 / 1,000 / 5,000        | 0.9 / 1.1 / 2.2                            | 0.3 / 0.4 / 0.4                                                                           |
| Someone else's letter, 100 / 1,000 / 5,000            | 0.4 / 0.7 / 2.8                            | 0.02 / 0.04 / 0.08                                                                        |
| Opening a folder's page, first 60 blocks of 5,000     | 28 to 29                                   | 13 to 15                                                                                  |
| Opening a shared page, 100 blocks                     | 10 to 15                                   | 1                                                                                         |
| 1,000 blocks                                          | 67 to 102                                  | 6 to 8                                                                                    |
| 5,000 blocks                                          | 345 to 526                                 | 29 to 45                                                                                  |
| Loading the engine, and the first in the process      | 7 to 8, 32                                 | 1.5 to 2, 6                                                                               |
| Memory: the engine, and a shared page of 5,000 blocks | 17 MB, 57 MB                               | 15 MB, 21 MB                                                                              |
| In the APK                                            | 0.8 MB of bytecode (compressed), once      | 4.0 MB for each ABI (1.8 compressed)                                                      |
| Recordings of the editor, and plume-yjs's suite       | 385 of 385, 97 of 97, from Kotlin          | The same by its own harness (one test of the suite is left out in both)                   |
| To maintain                                           | Nothing more: the web runs the same source | A second engine: every change made twice and compared, Rust in the build, 30 lines of JNI |

- **A letter is no reason for Rust** on pages people have: four times 1.1 ms in a shared page of 1,000 blocks. In one of 5,000 it is
  half a frame, and all of one for the slowest letters (3.4 ms here, 95 of 100).
- **Opening a long shared page is one.** Asking for the `first` blocks saves only a tenth of it: the Yjs document is read whole. It
  can be done on another thread before the view needs it, as the iPhone's `prepare` does for the script; that comes first.
- To ask again on a phone: a letter over 8 ms (95 of 100) in 1,000 blocks, or a shared page of 1,000 blocks that holds the main thread for
  over 100 ms with the reading moved off it.

With Rust beside it: `cargo build --release -p plume-ffi` in `packages/plume-rs`, then
`./gradlew :plume:keystroke -Pplume.rust=<target>/release`, and `-Pplume.memory=Hermes` or `Rust` for memory.

## SQLite

`androidx.sqlite`'s bundled driver 2.8.0-rc01, which has SQLite 3.53.4, the iPhone app's. It is a release candidate on
purpose: 2.7.1, the newest stable one, has 3.50.1, and SQLite before 3.51.3 can corrupt a file in WAL mode when two
connections write or checkpoint at the same instant (sqlite.org/wal.html, "The WAL-Reset Bug"; also fixed in 3.50.7 and
3.44.6). The core has four to a file. Move to the first stable driver with 3.51.3 or later; `SqliteTest` fails below that.

Android's own is no way out: 3.22 on Android 9, inside the range of that bug, without the trigram tokenizer, `RETURNING` and
`->>`, which the store needs, and an app cannot load PowerSync's extension into it. The extension is 0.5.4, as on iOS.

## Speed

On the JVM of an M3 Mac, 29 December 2026, Hermes without compiled JavaScript as on a phone: three runs, two of them on a quiet machine
(a load of 7 to 8, then 52). The iPhone app's are from its simulator on the same Mac a day before, also without compiled JavaScript,
at a load nobody wrote down. A phone is slower than both.

|                                                      | Here                 | iPhone app         |
| ---------------------------------------------------- | -------------------- | ------------------ |
| From nothing to the first answer, 7,000 pages        | 59 to 65 ms          | 95 and 132 ms      |
| of it, making the engine and running the scripts     | 40 to 46 ms          | not measured apart |
| of it, opening the database                          | 18 to 21 ms          | 17 and 26 ms       |
| Opening a workspace, to Home                         | 49 to 69 ms          | 75 ms              |
| 97 measures of the core (`:core-host:speed`), median | 0.99 of the iPhone's | 1                  |

The start counts everything from the first line of Kotlin, the scripts too. A new process adds loading the libraries, which is
not in it. The budgets are `packages/host/test/speed/budgets.ts`.

## Dependencies

Every version is exact, and `gradle/verification-metadata.xml` has the SHA-256 of every library, plugin and tool that Gradle
downloads: a build stops at one that differs or is not there. Only the files that describe them (`.pom`, `.module`) are taken as they
are: which of those Gradle reads differs from one machine to the next, and one that names something else leads to a file without a
checksum here, where the build stops. After a change of versions, look at the difference of what this writes:

```sh
./gradlew --no-daemon --write-verification-metadata sha256 help
./gradlew --no-daemon --write-verification-metadata sha256 :app:assembleDebug test
```

`aapt2` for Linux is in it by hand, since a Mac asks only for its own. A build of the app needs about 1 GB beside the 1.2 GB of
downloads: Hermes comes with its symbols, for four kinds of processor.
