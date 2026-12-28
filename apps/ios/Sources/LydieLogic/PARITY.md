# Parity with the React Native app

One row for each file of `apps/mobile/src/core` whose rules a native app needs. Change the row with the code.
Tests are counted in the TypeScript file; a test here has the name of the one it is. Run them: `Tests/logic.sh`.

| TypeScript             | Swift                          | Tests  | Deliberate differences                                                                                     |
| ---------------------- | ------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------- |
| `tree-drag.ts`         | `TreeDrag.swift`               | 6 of 8 | An item says its section. State's `canArrange` says whether its top takes pages, not the name "shared"     |
| `home.ts`              | `TreeDrag.swift` (`treeItems`) | 1 of 4 | Only what a drag needs of the list; no tabs                                                                |
| `collection-drag.ts`   | `BoardDrop.swift`              | 2 of 6 | `dropPlace` also for one column, since SwiftUI's columns take their drops themselves                       |
| `collection-layout.ts` | `OnScreen.swift`               | 3 of 3 | Heights stay with the views (`ScaledMetric`)                                                               |
| `collection-table.ts`  | `TableColumns.swift`           | 2 of 3 | The tests start from State's columns                                                                       |
| `collection-chart.ts`  | `ChartMarks.swift`             | 1 of 7 | `thinned` gives the places of the points. No ring: `SectorMark`                                            |
| `toast.ts`             | `ToastQueue.swift`             | 7 of 7 | A value: every call says the time, `nextAt` says when to call `pass`. It holds an action and cannot run it |
| `swipe.ts`             | `ToastThrow.swift`             | 1 of 4 | Only the toast's part. Rows have the system's `swipeActions`                                               |
| `hold-drag.ts`         | none                           | 0 of 0 | The system's drag decides when a hold is one. Its two tests are in `collection-drag.test.ts`               |
| `page-cover.ts`        | `PageCover.swift`              | 2 of 3 | `#rgb` is read here; React Native reads it itself. An unknown gradient is nil and no crash                 |
| `page-icon.ts`         | `PageIcon.swift`               | 1 of 2 | The colour by name: its light and dark are in `Design/Tokens.swift`                                        |

26 of 47. The other 21:

- 12 test what is a driver's in `@lydie/contract/screens`, which no app does again: steps and who would see a page,
  what a dropped card writes and how it is painted, `cellPress`, reading a chart, Home's notice, where a new page goes.
- 6 are the system's here: row swipes (3), a hold that becomes a drag, the pull at an edge, the shares of a ring.
- 2 hold tables that `scripts/design/design.test.ts` checks for this app (covers, icon colours).
- 1 is about a bar of tabs this app does not have.

## For Kotlin

Functions over values, and one struct with `mutating` functions (`ToastQueue`), which is a class there. Places are
`Double` in points (dp). Nothing here reads a clock, a font or a view.
