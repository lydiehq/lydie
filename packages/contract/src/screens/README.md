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

Each screen has a folder: `contract.ts` has the schemas, `screen.ts` the driver.

| Screens                                | What they are                                                                                                   |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| collection                             | the views of a collection; a `*-body.ts` is the state of each way to draw one                                   |
| collectionViews, viewOptions, moveCard | the sheets over it (`collection-sheets/`): its views, what one shows, a card's column                           |
| home                                   | the page tree in its sections                                                                                   |
| pageMenu                               | what can be done with the page that is open, and where it is                                                    |
| rowActions                             | what is chosen from the menu or a swipe of a row, whichever list shows it                                       |
| pageHead, pageProperties, editProperty | what stands over a page's text, every property, and the editor of one (`page-head/`). The text is the editor's  |
| movePage, trash, search                | picking where a page goes, what was deleted, the pages to go back to and what is found                          |
| inbox, comments                        | what others said to the person, and the comments of a page                                                      |
| workspaces, signIn, deleteAccount      | the account (`account/`): a phone's workspaces, signing in, and deleting the account, which only the web offers |
| captures                               | what other apps sent and is not saved yet                                                                       |

A sheet is a screen of its own. A row's menu is not.

## The menus of rows

A system menu and a swipe need to know what they offer before a finger is down, so the list says it (`home`, `search`,
`collection`): a row's `menu` is a short key, and the State's `menus` says once what each key offers, since nearly all
rows offer one of two or three menus. No row opens a screen, and one question to the store covers all rows in State.
`menu` is null until it is known what the person may do, for a page that is gone or not on this device, and where the app
gives the driver no `menus` port. Any other list can say the same with `createRowMenus` (`pages/menus.ts`).

What is chosen goes to `rowActions`, as `choose` with the page and the action. A shell opens that screen once, with the
workspace, and closes it with the workspace. It holds the questions that stand and the ways back that were offered, so
Undo works after the row, its list or the sheet is gone, and two pages trashed one after the other each have their own.
It looks at the page again when something is chosen: what is no longer offered does nothing. A choice with a second step
asks for it by an Effect: `movePage` opens the screen of that name, `askName` is answered by `rename`.

`pages/` is what those over the page tree share: the tree, where pages are, moving them, finding them,
who wrote something and when. `pages/move-rule.ts` says when a move is refused and when it asks first; the
web's sidebar and dialogs ask there too (`confirmMove` in @lydie/plugin-api). `PageReads`
(`pages/reads.ts`) names what they read; an app answers each name with a query of its store
(`pageReads` in @lydie/store). `schema.ts` has the parts of contracts that several have: a
toast, a haptic, a question (`confirm`, answered by the action `answer`).

## What crosses the boundary

- **A shell in the core's language and thread** uses the driver as it is. What did not change is the
  same object as before, so a row that is the same is not drawn again.
- **Any other shell** talks JSON through `serveScreen` (`host.ts`): one whole State first, then one
  patch for each turn of the core in which something changed. Each has a `rev`, one more than the last.
  A shell that misses one, or whose patch does not fit, says `resync`.
- **Patches are derived** by comparing two States (`patch.ts`). Never write one by hand. There are two:
  `set` a value at a path, and `list`, the new order of a keyed list with its new entries.
- **Lists are windows.** State has the total, the sections with their counts, and only the rows near
  the screen: in steps of 25, one step past it on either side, so 50 to 100 on a phone. Another project
  shipped 3,137 rows for a screen showing ten, and it took 154 ms. Here 75 rows of a table with five
  columns are 44 KB, a step of the window 17 KB and a tick 110 bytes. A list that is small by nature
  (views, templates, a month's days) goes whole, and so does the tree, which is cut off level by level.
- **Ids are stable.** An entry of a list that changes has an `id` that is its own, never its index, and
  the same in every State. A list whose entries have none is replaced whole.
- **A list has an id once**, in every State that is posted, also one that is replaced a moment later: patches and native
  lists go by it, and a second one can end the app. Two lists may have the same page (a favorite is in the tree too). A
  driver that joins the answers of several queries has to settle this, since they come one after the other: the tree
  draws a page in the level that answered last. Recording and random play look at every State on the way.
- **An id is said once**, by the thing itself. Entries of a list that refer to something else over and
  over (the cells of a table to their columns) say its short `key`, which `createKeys` gives and the
  thing says beside its id. A key is the same for as long as the screen is open and means nothing
  elsewhere: actions and effects have ids. Recording fails when a State says an id more than four times.
- **What is secret goes in and never comes out.** A password or a code is in the one action that uses it,
  not in a State or an Effect, and stays in the shell's field until then; a token is not in the contract at
  all. Recording fails when a State or an Effect says a `password` or `code` that an action had. A shell
  does not log these actions.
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
hints. So a drag is not in State while it lasts. The drop is an Action. The one measure that is there
(a column's `width`) is a setting of the view, and a shell may bound it.

## Undo

An action that takes something from where the person is looking, or whose result they cannot see, says so in a
toast with Undo. One whose result stays in front of them says nothing (a rename, a value, a favourite, a card or a
page put elsewhere among those it was with), and neither does one whose way back is beside it (a resolved comment).

- What makes or restores something has no Undo, as a duplicate: taking it back out of its turn would throw away what the
  person has put in it since. The runtime refuses to give such a step a name.
- A toast's `undo.step` goes back in the action `undoStep`. It takes back that step and no other, whatever was done
  since, and also after the screen has closed: the shell keeps the screen for as long as the toast shows.
- The runtime looks first (packages/runtime/AGENTS.md, "Undo over someone else's change"). What it refuses comes as a
  toast that says why.
- A toast that goes does nothing: what it would undo is already done. How long it shows is `durationMs`. A
  screen reader's shows longer, so a driver does not count the time.
- A driver offers it where its `writer` has a `history`. Where that is missing the toast has no button.
- The system's own undo (a shake, three fingers) is the app's and no Action: it takes back the last step of the whole
  session, whichever screen it was done on (`runtime.history`, one scope for all screens of a phone).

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
- `./gradlew :contracts:test` in `apps/android` does the same for the Kotlin.
- Both give every union a case it does not know, which has to be read as `unknown`. Without a compiler,
  `screens.test.ts` checks that `ScreenJson` has the module of every union.

## Which app does what

`generated/screens/parity.md` has every Action and Effect of every screen, and which app does it. It is
read from the code (`scripts/screens/ledger.ts`): an app has a screen when it opens its driver, does an
Effect when its switch over them names it, and an Action when it dispatches it. `scripts/screens/uis.ts`
says where each app draws a screen, which other screen does the same (`elsewhere`), and why it leaves
something out. `check:generated` fails when an app
lacks something without a reason, or has a reason for something it does.

The switch over Effects has to be one the compiler holds complete: in TypeScript it ends in `default:
unhandled(effect)`, which takes `never`; in Swift it has no `default`.

## Recordings

A recording is a specification. Before recording again, see which differ and why; a changed expectation is
reviewed apart from the code that needs it, and says why the old one was wrong. Never record everything again to make
code pass. (The repository's AGENTS.md, "Checks".)

A file in `generated/screens/recordings/` is a store as it starts, what happens step by step, and what
the screen then shows and asks for. The scripts are `scripts/screens/*-scripts.ts`; the store and the
operations they run on are the real ones. The tests record every script again and compare. A change that
is meant is recorded with `bun run screens`, and shows in the diff.

A script says by hand what is expected (`written.ts`): how the screen reads after each step, line by line,
and what it asks for. A step that says nothing expects nothing to change. Recording fails where the
driver does otherwise, so a script can be written before there is one. The collection's scripts are older
and say nothing by hand.

```jsonc
{
  "name": "ticks",
  "screen": "collection",
  "version": 1,
  "open": "…", // what the screen is opened with
  "context": { "me": "u1", "today": "2027-01-05", "canEdit": true /* … */ },
  "kept": { "expanded": [], "collapsed": [], "opened": [] }, // what this device remembers
  "server": { "search": { "rhubarb": [] } }, // what the server answers
  // An operation, or `sync`: a row as sync brings it, { table, id, set }.
  "seed": [{ "operation": "database.createRow", "input": {}, "repeat": 60 }], // {n}, {nnnn} count
  "before": [], // steps before the screen is opened
  "start": { "state": {}, "effects": [] },
  "steps": [{ "do": "dispatch", "action": {}, "expect": { "patches": [], "effects": [] } }],
}
```

Besides `dispatch` a step is `change` (someone else writes), `context` (another day, other rights),
`wait` (so much time passes), `arrange` (a sheet over a collection changes the view for this person), and `hold`, `fail` and `release` of the definition, the pages, the
screen's writes or the server. Expectations are for when nothing is on its way that is not held. `patches` lead from
the State before a step to the one after it.

### Random play

`bun run screens:fuzz [screen…] --runs 60 --seed 7` starts from the recordings' worlds and does what State
offers, what it does not, changes from elsewhere, and slow and failing work, in any order. After each step it
holds the driver to rules that are true of every screen (`scripts/screens/fuzz/play.ts`): patches lead to
State, only what is offered does something, a failure is told, nothing is left behind on closing. What
each State offers is `fuzz/offers.ts`, written from the contract and not from the driver.

A failure is made as short as it goes. Put it in `scripts/screens/found/`, where `fuzz.test.ts` replays it;
`known` in a file says why it is still so. `bun scripts/screens/fuzz/mutants.ts` plants bugs in the drivers to
see that the rules find them.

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

**The web app** is replayed so in headless Chromium (`bun run test:e2e:screens` in apps/web), over the harness's own
store and gates: its driver and its ports are part of what is looked at. The same suite plays recordings that
are altered in one place and expects each to be caught.

### What was decided for every platform

Held by these recordings. To change one is a decision and not a fix:

- What is the person's own is said as "You", and an agent's as "…, for you": `comments-yours`, `comments-threads`.
- A comment or a reply is deleted at once, with Undo: the same two.
- What the person wrote themselves can be changed in place; what an agent wrote for them cannot: `comments-edit`.
- A move that changes who sees a page asks first, and one that would be refused is refused before that:
  `home-other-people`, `movePage-sections`, `movePage-slow`.
- What goes out of sight has Undo, and a refusal says why: `movePage-undo`, `movePage-sections-undo`, `home-undo`,
  `moveCard-undo`, `pageMenu-trash-late`, `rowActions-trash`, and their `-refused`. A duplicate is said without it: `pageMenu-row`, `rowActions-row`.
- New pages go first where they are made: `home-local`, `home-sections`. No State shows it of a page made inside
  another; `pages/actions.test.ts` does.
- A restored page is asked to be opened (`trash-local`, the Effect `openPage`). The web goes there, a phone stays.

## A desktop screen

A design; nothing is built. A desktop does more with the same thing: it selects many, by ranges too, has a keyboard
focus, edits in place and shows more rows. What is under the pointer stays in the UI, as where a finger is does.

**A second contract that extends the first**, not optional parts of one contract. The driver of the second
wraps that of the first: it adds State and Actions of its own, hands every other Action on, and changes nothing of
what the first says. So:

- Every recording of the first is played on the second too, and what the first has in State must come out the same.
  That holds the two together, and no recording is written twice.
- The phones' generated types, switches and recordings do not change when a desktop learns something. With
  optional parts, each new one would be a case every phone passes over, and "null on a phone" would be a rule
  that nothing checks.
- What decides (whether a move asks first, where a page may go) stays below both, in `pages/`. Only what a set of
  pages adds to it is new there: `checkMove` takes a list already.

Selection and focus are State, not the UI's: which pages an Action is about, and what is selected when a page
goes, are decisions, and an agent or a test asks them of the driver. Wider windows need no contract: `showItems` says what
is on screen, and a port says how many rows beyond it are kept.

`home` as an example:

```ts
export const HomeDeskState = HomeState.extend({
  focus: maybe(z.string()), // the page the keys act on
  selected: z.array(z.string()), // in the order they are drawn
  editing: maybe(z.object({ page: z.string(), title: z.string() })), // renamed in place
  actions: z.array(PageAction), // what can be done with all that are selected
});
export const HomeDeskAction = z.discriminatedUnion("type", [
  ...HomeAction.options,
  act("moveFocus", { by: StepBy, extend: z.boolean() }), // with Shift the range grows
  act("select", { page: z.string(), how: z.enum(["only", "toggle", "range"]) }),
  act("clearSelection", {}),
  act("dropPages", { section: z.string(), parent: maybe(z.string()), before: maybe(z.string()) }),
  act("chooseForSelected", { action: z.string() }),
  act("startRename", { page: z.string() }),
  act("rename", { title: maybe(z.string()) }), // null: called off
]);
export const HomeDeskEffect = z.discriminatedUnion("type", [
  ...HomeEffect.options,
  act("reveal", { page: z.string() }), // the focus went off screen
]);
export const homeDeskScreen = (ports: HomePorts) => extendScreen(homeScreen(ports), desk);
```

To settle when it is built: a page that leaves the tree leaves the selection too, and `dropPage` of a selected
page stays about that one page, since that is what the first contract says it is.

## A new screen

Write down what the present one shows and does as schemas, with its sheets, and then as scripts: each
thing a person does, and what they see. Only then move what decides it into a driver (`createScreen`),
with the code there is where it is already pure, until the scripts hold. Where a script and the app
differ, find out which is wrong before changing either. Then have the present shell use the driver before
another is written: what the contract forgot shows there.
