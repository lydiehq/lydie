# AGENTS.md - apps/ios

The iPhone and iPad app: SwiftUI over the shared TypeScript core, which runs in JavaScriptCore. Licence: AGPL-3.0-only.
Building, testing and shipping: `README.md`.

## Layout

```
project.yml              names, versions, plists, entitlements; xcodegen writes the Xcode project from it
Package.swift            the modules; build.sh makes the app from it without Xcode
Sources/LydieCore/       the host: the context and its thread, SQLite, network, keychain, files
Sources/LydieContracts/  links to the Swift types generated from packages/contract
Sources/LydieApp/
  Shell/                 the screen host, where to go (Routes), toasts and questions, menus, push, capture
  Design/, Parts/        colours and sizes (generated from design/tokens.json), rows, marks
  Screens/<Name>/        one folder for each screen
  Harness/               replaying a recording, the host's checks, measurements
Sources/Lydie/           `main`
js/                      the web's globals and PowerSync's database over the host
js/phone/                the app's core: @lydie/host over this system, and every contract by name
UITests/                 one file for each contract, over Player.swift
Extensions/              the share extension and the widgets
```

## What never goes into Swift

- What a page may do, what a message says, how a value is written, the order of a list: that is State. If
  State lacks it, change the contract, not the view.
- What must happen at an occasion (sign-out, foreground, leaving a page): a function of `@lydie/host`, called
  from `js/phone` (`packages/host/AGENTS.md` has the table).
- SQL, HTTP, tokens. Swift gives the core SQLite, sockets and a keychain, and knows nothing of what is in them.

## Building a screen

`js/phone/screens.ts` opens all contracts already: a screen is only Swift.

1. `Screens/<Name>/`: an `enum <Name>: Contract` with the generated State, Action and Effect, and a
   `ScreenView(<Name>.self, open:)` with the views and a `switch effect` without a `default`.
2. Its line in `Shell/Routes.swift` in place of `Unbuilt`, and in `Harness.screen`.
3. `UITests/<Name>Tests.swift`: a `Reading` (what a finger does for each Action, what each Effect opens, what
   the accessibility tree must show) and a test for each recording. `SearchTests.swift` is the shortest. In a
   recording every other place is a placeholder with its name (`Route.place`), whether it is built or not.
4. `scripts/screens/uis.ts`: the ledger must have no gap without a reason.

Write all of it, then `./build.sh -compile`, which prints only errors and needs no simulator. When it builds,
`./verify.sh <contract>` once: it plays that contract's recordings. Both wait for their turn by themselves.
Everybody builds in this one folder and shares one simulator: never `xcrun simctl create`, and no build folder
or copy of the scripts of your own. A build has everyone's screens in it; an error in a file that is not yours is
somebody writing, so wait and try again.

The system's control comes first: `List`, `swipeActions`, `contextMenu`, sheets with detents, `searchable`,
`refreshable`. Views find their colours in `Ink` and their sizes in `Row`. A listed row takes `.pageMenu(id)`.

## Screens

`packages/contract/generated/screens/parity.md` has which of them are here and what they leave out. Each is in
`Screens/<Name>`, but for `pageMenu` of a row (`Shell/RowMenus.swift`), and `pageHead` and `pageProperties`, which
are in `Screens/Page` with the text.

## The page's text

`@lydie/host`'s `openText` has the page's Yjs document and the relay (`packages/sync/src/pages/relay.ts`);
PlumeKit has a second copy of the page, the replica, in the editor's own context on the main thread. Only Yjs
and awareness updates cross. Swift is the relay's `Replica` and nothing more. What must hold:

1. The replica never replaces the page: each side takes the other's updates, and no Markdown crosses. An empty
   replica adds nothing.
2. Nothing is taken from a replica that was opened to be read only, whatever it sends. A page the editor's
   schema cannot hold opens so, by the engine's own check before it is editable.
3. Until the page's text has arrived there is no editor: an empty document may only mean that it has not.
4. What was typed last is asked for, not waited for: `leaves("slides")` as the slide begins, `"covered"` under
   another screen and in the background, `"removed"` at the end. So the replica outlives its view: `close`
   answers after the view is gone.
5. Calls to a replica go one at a time, in order, and each is answered, also with a failure.
6. A replica that failed is asked once more for what it held, then a new one is made from the document.

A page on this phone is Markdown and has no replica: `packages/host/src/editor/plume-session.ts`.

What is typed in it is saved 0.4 s after the last letter, and while somebody types on without a pause, a second after
the first letter that is not saved: the most that an app which is ended without a word can lose is that second and
the write. It is saved at once as the app becomes inactive (before the background: the switcher, a call, Control
Center), when the text loses the keyboard, and when the page slides away, is covered or closes. The React Native app
waited for the pause of 0.4 s without a limit.

A body that could not be written (a full disk) is kept in memory, said over the text, and tried again after 3 s and
then ever later, up to 30 s, until it is written; typing goes on, since a page that stops taking it saves no more
(`packages/host/src/editor/local-text.ts`). An app that is ended before that loses it. What is typed in a comment is
kept by its page until it is sent, the account leaves or the app ends.

A link or a widget (`Arrival`) closes every sheet. A comment is kept; a property, a date and a time are written as
their field goes; choices are written as they are picked. What is typed in a sign-in, a search or a view's filter goes.

## Checks

What no recording shows: `./verify.sh --host`. Each is a launch argument (`Harness/HostTests.swift`,
`SafetyTests.swift`) that writes `selftest.json`, read by `verify.ts`.

- `-leaving`: nothing of an account stays. Against `packages/host/test/account-server.ts`, Ann signs in, opens her
  workspace and a page with an image, and something is shared to it. When the image is kept and the widgets and the
  share sheet have the account, she signs out; then the same again with Ben signing in instead. Expected each time:
  no `lydie-hosted-*` file of hers in Library, no `account-attachments/<Ann>`, no response for the image's address
  in `Caches/plume-images`, no title of hers in `widget.json`, no workspace of hers in `destinations.json`, and no
  session but Ben's in the secrets.
- `-comments`: a page's text and its sheet of comments tell each other what they must: a comment is marked where its
  quote is, a tap opens its thread, the sheet says which passage is gone, "Comment" begins one about what is selected,
  and the Undo of a deleted one works after the sheet has closed.
- `-saving`: no page takes typing it cannot save. An editor that cannot say what changed is saved whole; one that can
  say nothing keeps its text on screen, takes no more and says why; a workspace opens though the keychain takes
  nothing, and the page of the one before takes no more; a property that is being typed is written when a link closes
  its sheet; a web sign-in whose sheet cannot open, or never answers, ends.
- `-kill`, driven by `verify.ts`, for the rule under "The page's text". Fifteen times a title, a property and words in
  the text are typed in turn, the app is left (Settings opens) and ended 0, 50, 100, 250 or 500 ms later: every value
  typed before it was left must be there. Ended within 100 ms the app may not have heard yet that it was left, and is
  held to the rule for that: nothing from more than 1250 ms before is missing. Then thirty times
  letters are typed without a pause and the app ends itself (SIGKILL) right after one in the middle of a word, each
  time at another place in the second between two saves, and ten times more after a finger has scrolled for 1.4 s: what is stored is the text up to some letter, and no letter
  is missing that was typed more than 1250 ms before.
- `-photos`: a page of 40 JPEGs of 4032 x 3024, scrolled to its end and back. `phys_footprint` is never over 200 MB,
  and under 120 MB five seconds after the page closed. A simulator ends no app for its memory, so the number is the
  check.
- `-migration` makes its old install itself. Still to do, with a real one: the container of a React Native build with
  20 pages, two attachments, a collection and a signed-in account, saved as a folder here without real tokens. Copy
  it into the app's container before the launch, its keychain items under the service `app:no-auth`, and start
  twice. Expected each time: the page ids, titles and Markdown of a list saved with it; each attachment's bytes
  match its SHA-256 name; the account signed in and the same workspace open; `lydie_meta.schema_version` is the
  app's own.

By hand, on a phone: Japanese and Chinese input and autocorrection while someone else types on the page, and
VoiceOver's order through a page with images and tables, and whether an image flickers when it scrolls back. `Resources/PrivacyInfo.xcprivacy` names one reason, file
timestamps (C617.1), for `Files.swift` and SQLite's `stat`; compare its data types with the App Store answers.

## Known

- Taking up a page in Home while the app is slow to begin the drag: the page that was pressed is the one that moves,
  but the picture under the finger can be of the row the finger has reached. SwiftUI makes it from the row it asked
  last. A picture of our own (`onDrag(_:preview:)`) made the first drag after a start fail.
- A collection's table drops about one frame in five when it is flung through 2,000 rows (6,000 points a second, a
  release build in the simulator); slow scrolling drops 1 in 50. The time goes into SwiftUI making rows. To keep and
  reuse them, `CollectionTable` would have to be a `UICollectionView`.
- Links inside a table's cells are not elements of their own for VoiceOver: "Open link" is an action once the caret is
  in one.
- The app's modules are in Swift 5's language mode, so the compiler does not check for data races. Swift 6 mode would
  take the callbacks of `Core` and `Network`, which cross threads behind a lock, made `Sendable`, and PlumeKit's
  delegate methods, which UIKit calls on the main thread without saying so, isolated to it.

## Threads

The core has a thread of its own (`CoreThread`), the editor's engine is on the main thread, and they share only
messages. A screen's State is decoded off the main thread. A debug build reports a core held for over 50 ms and
a main thread held for over 16 ms (`Watchdog`).

## Installing over the React Native app

Databases, attachments, the `.installed` mark and the keychain items have that app's names and places
(`Folders`, `Keychain`). There is no `keychain-access-groups` entitlement, and none must be added: items would go
to another group and everyone would be signed out. `./build.sh -migration` holds this.
