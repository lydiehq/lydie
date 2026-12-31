# Parity with the React Native app

A record: where the rules in this folder come from. The TypeScript was `src/core` of the React Native app,
`apps/mobile`, which is gone; it is in the history before its removal. Tests are counted in the TypeScript file; a test
here has the name of the one it is. Run them: `Tests/logic.sh`.

| TypeScript             | Swift                          | Tests  | Deliberate differences                                                                                                                             |
| ---------------------- | ------------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tree-drag.ts`         | `TreeDrag.swift`               | 6 of 8 | An item says its section. State's `canArrange` says whether its top takes pages, not the name "shared"                                             |
| `home.ts`              | `TreeDrag.swift` (`treeItems`) | 1 of 4 | Only what a drag needs of the list; no tabs                                                                                                        |
| `collection-drag.ts`   | `BoardDrop.swift`              | 2 of 6 | `dropPlace` also for one column, since SwiftUI's columns take their drops themselves                                                               |
| `collection-layout.ts` | `OnScreen.swift`               | 3 of 3 | Heights stay with the views (`ScaledMetric`)                                                                                                       |
| `collection-table.ts`  | `TableColumns.swift`           | 2 of 3 | The tests start from State's columns                                                                                                               |
| `collection-chart.ts`  | `ChartMarks.swift`             | 1 of 7 | `thinned` gives the places of the points. No ring: `SectorMark`                                                                                    |
| `toast.ts`             | `ToastQueue.swift`             | 7 of 7 | A value: every call says the time, `nextAt` says when to call `pass`. It holds an action and cannot run it. Undoing the last brings the one before |
| `swipe.ts`             | `ToastThrow.swift`             | 1 of 4 | Only the toast's part. Rows have the system's `swipeActions`                                                                                       |
| `hold-drag.ts`         | none                           | 0 of 0 | The system's drag decides when a hold is one. Its two tests are in `collection-drag.test.ts`                                                       |
| `page-icon.ts`         | `PageIcon.swift`               | 1 of 2 | The colour by name: its light and dark are in `Design/Tokens.swift`                                                                                |

24 of 44. The other 20:

- 12 test what is a driver's in `@lydie/contract/screens`, which no app does again. They are beside it now
  (`packages/contract/src/screens`: arranging, drops, `cellPress`, Home's notice, where a new page goes) or, for the
  five that read a chart from a store, in `packages/host/test/screens`.
- 6 are the system's here: row swipes (3), a hold that becomes a drag, the pull at an edge, the shares of a ring.
- 1 holds a table that `scripts/design/design.test.ts` checks (icon colours).
- 1 is about a bar of tabs this app does not have.

## What that app did and this one does not yet

- How the photos added to a page are getting on: `uploadLine` in `@lydie/host`, over the bottom of the page, and
  "A photo here was not uploaded" with its reason and "Try again" (`hosted.photos.refused`, `retry`).
- A heatmap in words says how many days have a value. It said more: the total with its unit, the days with any, the
  current streak and the longest (`heatmap` in `@lydie/contract/collection` has all four).

## For Kotlin

Functions over values, and one struct with `mutating` functions (`ToastQueue`), which is a class there. Places are
`Double` in points (dp). Nothing here reads a clock, a font or a view.
