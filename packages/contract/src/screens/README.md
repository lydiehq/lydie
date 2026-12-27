# Screens

What a screen shows and what a person can do on it, specified once so that every platform can draw it
in its own way. A screen here is a contract, a driver that keeps to it, and recordings that say
exactly how. A shell (SwiftUI, Compose, React) draws and reports. It decides nothing that another
shell would have to decide again.

It is the arrangement the editor has (`packages/plume`): state and intents over JSON, and recordings
every adapter replays. Two outside models shaped it. From Crux (Red Badger) comes a core that asks for
effects by name and never does one itself. From Reflex (Shopify's name for Elm-style view models whose
state and actions are JSON) comes testing a screen without drawing it. Neither says how a long list
crosses the boundary; that part is ours.

## The parts

- **State**: everything the screen shows, as plain JSON. Labels, dates, numbers and messages are
  already text, because how they read is shared behaviour. What cannot be done is said (`canMove`,
  `press: "open"`), and so are loading, empty and failed.
- **Action**: everything a person can do, named for what they did (`dropCard`), not for what should
  follow. Scrolling is one too (`showItems`), since it decides what is read.
- **Effect**: what only the shell can do: go to a page, open a sheet, a toast, a haptic, scroll
  somewhere. An effect that needs an answer gets it as an action (`scrollToPeriod`, then
  `showPeriod`). Nothing waits in between.
- **Driver**: `screen(id, ports) → { state, dispatch(action), subscribe, onEffect, close }`. Its ports
  are the live queries, the operations and a timer, so it runs over any store. Pure TypeScript: no
  React, SQL or platform code.

`collection/` is the first one: `contract.ts` has the schemas, `screen.ts` the driver, a `*-body.ts`
the state of each way to draw a view.

## What crosses the boundary

- **A shell in the core's language and thread** uses the driver as it is. What did not change is the
  same object as before, so a row that is the same is not drawn again.
- **Any other shell** talks JSON through `serveScreen` (`host.ts`): one whole State first, then one
  patch for each turn of the core in which something changed. Each has a `rev`, one more than the last.
  A shell that misses one, or whose patch does not fit, says `resync`.
- **Patches are derived** by comparing two States (`patch.ts`). Never write one by hand. There are two:
  `set` a value at a path, and `list`, the new order of a keyed list with its new entries.
- **Lists are windows.** State has the total, the sections with their counts, and only the rows near
  the screen: 50 to 75, in steps of 25. Another project shipped 3,137 rows for a screen showing ten,
  and it took 154 ms. Here a step of the window in a table of five columns is about 25 KB, and a
  tick is 150 bytes. A list that is small by nature (views, templates, a month's days) goes whole.
- **Ids are stable.** An entry of a list that changes has an `id` that is its own, never its index, and
  the same in every State. A list whose entries have none is replaced whole.
- **Null and left out are the same.** Swift and Kotlin leave a null out when they write one, so no field
  may mean different things by the two. A field is `nullable().default(null)`, not `optional()`.

## Threads

No call may make a UI thread wait. `dispatch` and `receive` return at once and answer later, through
State or an Effect, also when something fails. A screen in another thread than its shell needs nothing
more for that. What a person has asked for since replaces what is still being read: the older query is
let go of, and what is on screen stays until the new answer is there. `close` lets go of all of it.
Writes already begun still finish.

What must answer the finger does so in the driver: a tick or a dropped card is in the State before it
is stored, and goes back if the store refuses it.

## What is not in State

Left to each platform on purpose: gestures and where a finger is, motion, scroll offsets, sizes and
insets, native controls, fonts, dark mode, which icon stands for a type, and the words of accessibility
hints. So a drag is not in State while it lasts. The drop is an Action. The two measures that are there
(a column's `width`, a cover's `height`) are settings of the view, and a shell may bound them.

## Versions

A contract has a `version`, which a whole State carries. These need no new one, since shells pass over
what they do not know: a new field in State or an Effect, a new Action, a new nullable field in an
Action, a new value or case (the generated types read it as `unknown`; draw something plain for it).
Anything else does: a field taken away or meaning something else, or one an Action now requires. The
old driver then stays until no supported shell uses it. A core and its shell usually ship together, so
this is for updates that bring only one of them.

## Generated types

`bun run screens` (`scripts/screens/generate.ts`) writes `generated/screens/`: JSON Schema, Swift
(`Codable`) and Kotlin (kotlinx.serialization). `check:generated` and the tests fail on drift. Copy
`native/ScreenSupport.swift` or `.kt` along with them: JSON values, and applying patches.

- Schemas keep to objects, lists, string enums and unions with a tag (`kind`, `type` or `op`). The
  generator refuses anything else. A filter is handed on as it is (`JSONValue`).
- Give each part that is used by name a `meta({ id })` that begins with the screen's name. Other ids
  are types every screen shares and get the prefix `Lydie`.
- `bun run screens:swift` compiles the Swift with Xcode's compiler and has it read every recording,
  apply its patches and write everything again. It is not in `check`, which also runs without Xcode.
- The Kotlin has not been compiled: there was no compiler. Do that before building on it.

## Recordings

A file in `generated/screens/recordings/` is a store as it starts, what happens step by step, and what
the screen then shows and asks for. The scripts are `scripts/screens/collection-scripts.ts`; the store
and the operations they run on are the real ones. The tests replay every file. A change that is meant
is recorded again with `bun run screens`, and shows in the diff.

```jsonc
{
  "name": "ticks",
  "screen": "collection",
  "version": 1,
  "open": "…", // what the screen is opened with
  "context": { "me": "u1", "today": "2027-01-05", "canEdit": true /* … */ },
  "seed": [{ "operation": "database.createRow", "input": {}, "repeat": 60 }], // {n}, {nnnn} count
  "before": [], // steps before the screen is opened
  "start": { "state": {}, "effects": [] },
  "steps": [{ "do": "dispatch", "action": {}, "expect": { "patches": [], "effects": [] } }],
}
```

Besides `dispatch` a step is `change` (someone else writes), `context` (another day, other rights),
`wait` (so much time passes), and `hold`, `fail` and `release` of the definition, the pages or the
screen's writes. Expectations are for when nothing is on its way that is not held. `patches` lead from
the State before a step to the one after it.

### Replaying them elsewhere

**A driver in another language** runs the seed on its own store and compares the State after each step,
not its patches: other patches to the same State are right too. Ids that are made have to be counted as
`scripts/screens/harness.ts` does: those of the screen's `newId` are `00000000-0000-7000-a000-` and a
number.

**A shell** needs no store. Its test gives the real screen a stand-in for the core that says the
recording's messages, and then:

1. Shows `start.state`, and compares the accessibility tree with it: each row in the window by its title
   and values in order, headings with their counts, `message` when there is nothing to draw, a box as
   checked or not, and nothing to press where State says it cannot be.
2. For a `dispatch` a person can make by hand, does it on the native view (a tap on that row, a swipe to
   that column) and checks that the shell says that Action and nothing else but `show…`. The others it
   takes as said.
3. Applies the patches, compares again, and checks that each Effect reached the platform once.

## A new screen

Write down what the present one shows and does, as schemas. Move what decides it into a driver, with the
code there is where it is already pure. Record it. Then have the present shell use it before another is
written: what the contract forgot shows there.
