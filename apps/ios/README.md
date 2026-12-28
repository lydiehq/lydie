# The iOS app

SwiftUI over Lydie's TypeScript core in JavaScriptCore. How it is made: `AGENTS.md`.

Needs Xcode, Bun (`bun install` at the repository's root) and `brew install xcodegen`.

## On a simulator, without Xcode

```sh
xcrun simctl boot <udid>            # no window
export SIMULATOR=<udid>
./build.sh                          # the app, on this simulator's notes
API=http://localhost:4100 DEBUG=1 ./build.sh   # with accounts, on a local server
./build.sh -seeded                  # over 7,000 pages
./build.sh -selftest                # the host's own checks
./build.sh -conformance "$PWD/../../packages/runtime/conformance"   # what every operation does, on this SQLite
./build.sh -migration               # an install over the React Native app
./build.sh -wiring                  # shared things, visits, the widgets
./build.sh -measure
./build.sh -none && ./replay.sh     # the contracts' recordings, on the real screens with a finger
./replay.sh -only HomeTests/testLocal
```

One of these at a time on a simulator: each ends the app the other is using. `bun test design` checks that the
Swift made from `design/tokens.json` is up to date.

## In Xcode

`xcodegen`, then open `Lydie.xcodeproj`. Debug is "Lydie Dev" (`co.lydie.app.dev`) on a local server.

## To TestFlight

Once:

1. In the developer portal, register the App IDs `co.lydie.app.share` and `co.lydie.app.widget` with the
   capability App Groups, group `group.co.lydie.app`, and turn the same on for `co.lydie.app`. The export makes
   profiles and certificates, but registers no App ID.
2. In App Store Connect, Users and Access, Integrations, make a **team** key with the role Admin (cloud signing
   needs it). Keep the `.p8` file outside the repository.

Each time: raise `CURRENT_PROJECT_VERSION` in `project.yml` (7 is the first of this app; the React Native app
ended at 6), then

```sh
export ASC_KEY_ID=… ASC_ISSUER_ID=… ASC_KEY_PATH=~/…/AuthKey_….p8
./ship.sh archive     # unsigned, then signed ad hoc with each part's entitlements
./ship.sh export      # signed by Apple's cloud
./ship.sh upload
```

## Dependencies

- PowerSync's SQLite extension 0.5.4, a Swift package with a checksum: 0.8 MB in the app.
- SQLite 3.53.4, downloaded from sqlite.org by `prepare.ts` and checked: the system's has no way to load an
  extension.
- `packages/plume/native`, the editor.
