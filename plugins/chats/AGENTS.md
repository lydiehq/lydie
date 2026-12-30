# AGENTS.md - @lydie/plugin-chats

Built-in plugin: chats with agents. A chat is a conversation with a coding agent that runs on this
computer and works on the workspace through Lydie's MCP tools. It is not a page: it has no body
and no properties, it is not in the document tree, and the shell keeps it apart from the notes.

Not out yet: the web app starts it only for a Lydie admin (`AccountUser.admin`, from the core's
session) and in the end-to-end builds (`pluginsFor` in `apps/web/src/plugins.ts`). For everyone
else it is not started and not listed in Settings → Plugins.

Off until turned on (`optIn`). While it is off (`whenOff` in `index.tsx`) two things of it are
there: its page in Settings, and, where an agent's command is on this computer
(`app.services.agents.installed()`), a notice in the sidebar: "Use Claude in Lydie", with "Set up"
(opens the page) and a way to dismiss it for good (`Offer.tsx`). Nothing is looked at but the
PATH, and what is found stays on the device.

Settings → Chats (`SettingsPage.tsx`) is the plugin's own page, after Linear's "Coding tools":
the switch "Chats with agents" (the plugin's own switch, the same as the one in Settings →
Plugins; the window reloads), then each agent with whether it is on this computer and how it signs
in. No API key is asked for or kept: an agent uses the sign-in it has in a terminal.

Licence: AGPL-3.0-only.

The entry (`index.tsx`) registers everything at once (the editor's reveal extension and overlay,
views, commands, the dock, the sidebar section); the screens themselves (`ChatView`, `Writing`,
`Ask`, `Start`, `SettingsPage`, the docked `Chat`) load on first use through `lazy.tsx`, since
they bring motion and the Markdown renderer, and are fetched once the app is idle where agents
can run. Keep what the entry imports small.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
  Starting an agent's process is the shell's (`app.services.agents`, the "agents" permission), as
  the folder's MCP toggle is: it changes nothing in the workspace by itself.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

- **The home page leads with the box** (`Start.tsx`, a `home` contribution where agents can
  run): "What should Claude Code do in your notes?" and the box, with the home page's "Jump back
  in" under it. Nothing exists until something is said: the first message makes the chat
  (`create`, with the model last picked for that agent), sends it (`startChat`: a retry after a failed send reuses the chat it made; the ask box does the same), and the tab becomes the chat
  with the box gliding down to where a chat's box is (`GlideBox` from @lydie/ui: the two boxes share a
  `glideId` per tab, `boxGlideId`, and differ in `place`, so motion hands the one over to the
  other as a layout animation; the chat's scroller is a `GlideScroller`). "New chat" (`chats.new`,
  the section's "+") opens the home page.
- **The sidebar's "Chats" section** (`Sidebar.tsx`, order 20: under the documents, above the
  trash): the workspace's chats, newest first, six shown and the rest behind "Show all". A row's
  context menu opens it in a new tab, saves it as a page or deletes it. Without
  `app.services.agents` (the web app, a cloud workspace) the section is not there.
- **A chat's tab** (`ChatView.tsx`, `/chats/<id>`): the title (editable), what was said (the
  person's messages as bubbles on the right, the agent's as Markdown), the turn, and the box.
  Beside the title: "Following", "Minimize", "Save as page", "Delete chat" (which asks first).
  "Undo its changes" (`history.undoSession` for the chat's sessions) is beside the pages the
  turn changed.
- **The box** (`Composer.tsx`, the same on the home page, in a tab and in a docked chat): Enter
  sends, Shift+Enter a new line; the draft is tab state in a tab. Its menus pick the agent for
  the next message and the agent's model (`AgentInfo.options` of category "model", there once the
  agent has run on this device; the choice is the chat's, `setOption`, and is remembered per
  agent for new chats). Send is a round button with an arrow; a round "Stop" takes its place while the agent works. The menus' labels are
  cut before Send gives way. The box's border does not change with focus.
- **"@" in the box** (`mentions.ts`): lists the open pages (the active tab's first) with their
  headings (`app.editor.outline`), then pages found by what was typed (`doc.search`). Picking one
  writes "@Title" or "@Title#Heading" into the message and remembers the page's id; a mention
  typed over is dropped (`mentionsIn`). The list is an ARIA listbox the field drives.
- **Starters** (`STARTERS` in `Start.tsx`): chips under the home page's box while it is empty;
  one click writes the request into the box, it is not sent.
- **Ask from anywhere** (`Ask.tsx`, command `chats.ask`, Mod+J, an overlay): the box over
  whatever is on screen, starting with the open page mentioned. Sending makes a chat and docks
  it, so the page stays in view.
- **Under the title**: the plan the agent runs on and how full its context is (`Meter`, from
  `AgentInfo.account` and `ChatState.usage`; nothing until the agent reports them). Settings →
  Chats says "Signed in: …" for an agent that reported an account.
- **Collections**: a turn that adds pages to a collection opens the collection beside, once, and
  says "Added 8 pages to Books"; the rows are not opened as tabs. The databases plugin makes
  them land one after another.
- **Following the writing**: while a page's text is revealed (`revealRuns`, `revealPosition`),
  the page scrolls to keep the writing in view until the person scrolls by hand.
- **Docked chats** (`Dock.tsx`, a `layer` contribution; `dock.ts`): "Minimize" in a chat's tab
  puts the chat in the window's bottom right corner, over whatever the tabs show, and the tab
  goes to the home page. One docked chat is open as a small window (the whole chat, `compact`),
  the others are bars beside it; four at most, the oldest making room. Its header opens it as a
  tab, closes it to its bar or takes it out of the corner. The open one is resized by its top
  edge, its left edge or the corner between them (`resized`; the size is a device setting, a
  double click on an edge puts the default back). Which chats are docked is a device
  setting per workspace. Pages a docked chat's agent writes open as tabs behind it.
- **Save as page** (the chat's tab, a row's context menu, `chats.saveAsPage` in the palette):
  `doc.create` at the top of the workspace with the chat's title and what was said as Markdown
  (`chatMarkdown`: the person's messages as block quotes, the agent's as they are), opened in a
  new tab. A copy: the chat stays, and the page is the person's to edit.
- **The turn** (`present.ts`): while the agent works and has nothing to say, one line with a light
  running over it names the step it is on (`WorkStatus`, `workingLabel`: "Writing “Trip to
  Lisbon”", "Editing “Groceries”", "Searching for “rent”"; Lydie's tools in plain words, other
  tools by the agent's own title). A step that names its page by id says the page's title once
  it is known here, and only the verb until then ("Reading"): never "a page". Once it writes, the steps fold into "Worked for 14 s · 5 steps" (`Work`: a button that
  unfolds the steps, each with how it went), and after the turn the pages it changed are links
  ("Wrote Trip to Lisbon"). The steps stay with the chat: when the turn ends they are on its
  last message (`ChatMessage.work`) and shown above it, for every turn, also after a restart.
- **Messages arrive** (`Arrive`): one just said comes up into its place in about 0.2 s; those
  from before the chat was opened are there at once.
- **The reply** is Markdown set like a page (`StreamingMarkdown`, @pierre/words), written out at
  an even pace (`smooth.ts`: at least 90 characters a second, a backlog worked off in a sixth of
  a second, never half a word). A message that arrives while the chat is open is written out
  that way even when it came whole (Claude Code sends replies whole), carrying on from what was
  already shown as it streamed (`shownOfReply`); messages from before are shown at once.
- **Following the agent** (`follow.ts`, `Follow.tsx`; "Following" in the box, on by default, a
  device setting): a `create_doc` call that has named its page opens a tab beside the chat at
  once (`/chats/writing/<chat>/<call>`: the title, "Writing", skeleton lines), without taking the
  focus (`open(…, { mode: "split", focus: false })`). When the page exists, that tab goes to it
  (`navigateTab`) and its text is revealed. A placeholder is pending, landed or failed, keyed by
  its call; a created page goes to the placeholder whose call has finished (calls finish in any
  order). Reveal requests and armed edits end at a time, with a timer that tells the editors, and
  an edit whose turn ends unreported is disarmed. Pages the agent edits open beside too, three a turn
  at most. What the chat acted on is module state by chat (`followChat`): opening the pane
  remounts the chat's view. A chat opened on a turn already under way replays nothing.
- **The reveal** (`reveal.ts`): words fade in one after another, in reading order, in about 2.6 s
  for a whole page. An editor made the moment a written page opens has the reveal in its first
  state (`revealArmed`), and `RevealOverlay` starts a late one before the browser paints, so the
  text is never shown whole for a frame first. A run's stop names the run (`stopReveal`), so a
  timer of a run that a newer one replaced does not end it. The tab of a page being written is laid out as
  the page will be, so nothing moves when it becomes the page. Decorations only (`starting:opacity-0` and a `transition-delay` per word):
  the document, the file and what is saved are untouched, and the text is all there at once for
  search and screen readers. It is a way to show text that arrived whole: agents send a page's
  body in one call.
- **An edit, where it happens** (`follow.ts` `armEdit`, `RevealOverlay`, `ghost.ts`): an
  `update_doc` call names its page before it says what changes (Claude Code's adapter sends a
  call's input a top-level field at a time: `id` a second or more before `edits`, which arrive
  whole, old and new text together, just before the change). So the page opens beside the chat
  when the call names it. When the change reaches
  the editor (a transaction from outside while the page is armed), `changedBlocks` finds the
  top-level blocks it replaced: a copy of how they looked (`ghostOf`, a sibling of the editor's
  element, never in the document) stays over their place, dims and leaves in 0.75 s, and then
  the new blocks are revealed word by word, only there. The new text is whole
  from the start: this replays it. Nothing of it with reduced motion.
- **Settings → Chats**: the switch, the agents, which are on this computer and how each signs in.

## Not done

Chats in cloud workspaces and on the web, chats that sync between devices, attaching pages to a
message (`@`), choosing a model, several agents on one task, a dot in the sidebar for a chat whose
agent is working. The pane that opens beside the chat appears at once (its content glides in;
the layout has no animation).
