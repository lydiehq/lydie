# The iOS app

SwiftUI over Lydie's TypeScript core in JavaScriptCore. How it is made: `AGENTS.md`.

Needs Xcode, Bun (`bun install` at the repository's root) and `brew install xcodegen`.

## Does it build, and does it work

```sh
./build.sh -compile         # only errors; no simulator
./verify.sh trash           # builds, then plays a contract's recordings on the real screen, with a finger
./verify.sh                 # all of them, and the tests of the editor
./verify.sh --core --host   # what every operation does on this SQLite; the keychain, shared things
```

Each waits for its turn (`scripts/heavy.sh`) and uses the one simulator there is, "lydie-shared", which
`verify.sh` makes, boots without a window, and shuts down. Logs: `build/logs/`. `bun run design:check` at the
repository's root checks that the Swift made from the web's theme is up to date.

## To look at it

```sh
xcrun simctl boot lydie-shared
API=http://localhost:4100 ./build.sh    # the app; with accounts, on a local server
./build.sh -seeded                      # over 7,000 pages
RELEASE=1 ./build.sh -measure
xcrun simctl shutdown lydie-shared
```

## In Xcode

`xcodegen`, then open `Lydie.xcodeproj`. Debug is "Lydie Dev" (`co.lydie.app.dev`) on a local server.

## To TestFlight

Once:

1. In the developer portal, register the App IDs `co.lydie.app.share` and `co.lydie.app.widget` with the
   capability App Groups, group `group.co.lydie.app`, and turn the same on for `co.lydie.app`. The export makes
   profiles and certificates, but registers no App ID.
2. In App Store Connect, Users and Access, Integrations, make a **team** key with the role Admin (cloud signing
   needs it). Keep the `.p8` file outside the repository.

Each time: raise `CURRENT_PROJECT_VERSION` in `project.yml` (App Store Connect takes a number once) and commit it. Build
that commit in a clean export, so that nothing uncommitted is shipped:

```sh
mkdir <folder> && git archive <commit> | tar -x -C <folder>
cd <folder> && bun install --frozen-lockfile && cd apps/ios
../../scripts/heavy.sh ./ship.sh archive            # unsigned, then signed ad hoc with each part's entitlements
bun check-shipped.ts build/ship/Lydie.xcarchive     # is it fit to ship? Stop when it says FAIL
./ship.sh export                                    # signed by Apple's cloud
./ship.sh upload
```

`export` and `upload` need `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_PATH` in the environment: the team key. Load them
from a file outside the repository. `ship.sh` does not run `check-shipped.ts` itself. It fails on a missing or an extra
entitlement (a keychain group would sign everyone out), the test harness, a source map, a path of this Mac, a wrong
server address, and parts of different versions.

## Sign in with Apple, once

In the developer portal, by an admin of the team:

1. Identifiers, `co.lydie.app`: turn on "Sign in with Apple" as a primary App ID; the same for `co.lydie.app.dev`,
   grouped with it, if the development build should have it. Profiles made before must be made again.
2. Keys: a new key with "Sign in with Apple" for `co.lydie.app`. The server needs the `.p8` file (one download only),
   the key's id and the team id, to exchange authorization codes and to revoke Apple's grant when an account is
   deleted. The app needs none of them; never put them here.
3. The server accepts identity tokens whose audience is the bundle identifier, `co.lydie.app.dev` only on a
   development server. A Services ID is only for signing in with Apple on the web.
4. Services, Sign in with Apple for Email Communication: register the domain Lydie sends from, or mail to people who
   hid their address does not arrive.

Then on a device: a first sign-in (Apple gives the name and address that once), a second, closing the sheet, an address
that already has a Google account, deleting the account in the web app, and that Lydie is gone from Settings, Apple Account, Sign in
with Apple. To get the name again, remove Lydie there first.

## Before the App Store

- `LYDIE_UPDATE_URL` in `project.yml`: the public TestFlight link, later the App Store page.
- `MARKETING_VERSION` goes up with a release: the app names itself to the server by it (`mobile/<version>`), which can
  then refuse a build that is too old.
- By hand on a phone, both hosted and not, offline and signed out: share a Safari page, selected text, a HEIC photo, a
  screenshot from its editor, a PDF from Files and several photos; "New note" and "Search" on the icon with the app
  closed and open; both widgets in light, dark and tinted, the Lock Screen button, and a page opened from each.

## Dependencies

- PowerSync's SQLite extension 0.5.4, a Swift package with a checksum: 0.8 MB in the app.
- SQLite 3.53.4, downloaded from sqlite.org by `prepare.ts` and checked: the system's has no way to load an
  extension.
- `packages/plume/native`, the editor.
