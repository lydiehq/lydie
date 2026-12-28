# AGENTS.md - apps/ios

The iPhone and iPad app: SwiftUI over the shared TypeScript core, which runs in JavaScriptCore. It replaces
`apps/mobile`, which stays as the reference until Home and the page work here. Licence: AGPL-3.0-only.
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
   the accessibility tree must show) and a test for each recording. `SearchTests.swift` is the shortest.
4. `scripts/screens/uis.ts`, then `bun run screens`: the ledger must have no gap without a reason.

The system's control comes first: `List`, `swipeActions`, `contextMenu`, sheets with detents, `searchable`,
`refreshable`. Views find their colours in `Ink` and their sizes in `Row`. A listed row takes `.pageMenu(id)`.

## Screens

| Contract                                             | Here                 |
| ---------------------------------------------------- | -------------------- |
| home                                                 | `Screens/Home`       |
| search                                               | `Screens/Search`     |
| pageMenu (of a row)                                  | `Shell/RowMenus`     |
| collection                                           | `Screens/Collection` |
| pageHead, pageProperties, the editor                 | not yet: together    |
| editProperty, collectionViews, viewOptions, moveCard | not yet              |
| movePage, trash                                      | not yet              |
| workspaces, signIn, deleteAccount                    | not yet              |
| inbox, comments                                      | not yet              |
| captures                                             | not yet              |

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

## Threads

The core has a thread of its own (`CoreThread`), the editor's engine is on the main thread, and they share only
messages. A screen's State is decoded off the main thread. A debug build reports a core held for over 50 ms and
a main thread held for over 16 ms (`Watchdog`).

## Installing over the React Native app

Databases, attachments, the `.installed` mark and the keychain items have that app's names and places
(`Folders`, `Keychain`). There is no `keychain-access-groups` entitlement, and none must be added: items would go
to another group and everyone would be signed out. `./build.sh -migration` holds this.
