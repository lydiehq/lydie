# AGENTS.md - @lydie/plugin-chats

Built-in plugin: chats with agents. A page with a `chat` property (the agent's id) is a
conversation with a coding agent that runs on this computer and works on the workspace through
Lydie's MCP tools.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
  Starting an agent's process is the shell's (`app.services.agents`, the "agents" permission), as
  the folder's MCP toggle is: it changes nothing in the workspace by itself.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

- **A chat is a page.** "New chat" (`chats.new`, shown where `app.services.agents` exists: desktop
  folder windows) makes a page under a top-level "Chats" page, with `chat: <agent id>` in its
  properties, and opens it. The first message names the page (`chatTitle`).
- **The conversation is the page's body**, in the ordinary editor: the person's messages are
  block quotes, the agent's replies the Markdown between them. The main process appends to it
  (`doc.updateBody` with an `append` edit, as the person, off the undo stack), so the chat is
  searched, linked, synced and exported as any page, and can be edited.
- **`ChatBody`** (a `body` document slot) keeps the editor where it is and, for a chat, adds under
  it the turn and the box to write to it (Enter sends, Shift+Enter a new line; the draft is tab
  state). The box's menu picks the agent (`doc.setProperties`); "Stop" cancels the turn; "Undo its
  changes" runs `history.undoSession` for the chat's sessions.
- **The turn** (`present.ts`): while the agent works and has nothing to say, one line with a light
  running over it names the step it is on (`WorkStatus`, `workingLabel`: "Writing “Trip to
  Lisbon”", "Searching for “rent”"; Lydie's tools in plain words, other tools by the agent's own
  title). Once it writes, the steps fold into "Worked for 14 s · 5 steps" (a `<details>`), and
  after the turn the pages it changed are links ("Wrote Trip to Lisbon").
- **The reply** streams as Markdown set like the page (`StreamingMarkdown`, @pierre/words), at
  an even pace (`smooth.ts`: at least 90 characters a second, a backlog worked off in a sixth
  of a second, never half a word). A reply that lands in the page without having been seen
  streaming (Claude Code sends replies whole) is revealed there instead (`takeRevealInPage`).
- **Following the agent** (`follow.ts`, `Follow.tsx`; "Following" in the box, on by default, a
  device setting): a `create_doc` call that has named its page opens a tab beside the chat at
  once (`/chats/writing/<chat>/<call>`: the title, "Writing", skeleton lines), without taking the
  focus (`open(…, { mode: "split", focus: false })`). When the page exists, that tab goes to it
  (`navigateTab`) and its text is revealed. Pages the agent edits open beside too, three a turn
  at most. What the chat acted on is module state by chat (`followChat`): opening the pane
  remounts the chat's view. A chat opened on a turn already under way replays nothing.
- **The reveal** (`reveal.ts`): words fade in one after another, in reading order, in about 2.6 s
  for a whole page. Decorations only (`starting:opacity-0` and a `transition-delay` per word):
  the document, the file and what is saved are untouched, and the text is all there at once for
  search and screen readers. It is a way to show text that arrived whole: agents send a page's
  body in one call.
- Without the service (the web app, a cloud workspace) a chat's page shows its conversation and a
  note that it continues in the desktop app.
- **Settings → Chats**: the agents, how each signs in, and an API key for those that take one
  (kept in the keychain by the shell; only "a key is stored" comes back).

## Not done

Chats in cloud workspaces and on the web, attaching pages to a message (`@`), choosing a model,
several agents on one task. The `chat` property shows in the properties panel. The pane that
opens beside the chat appears at once (its content glides in; the layout has no animation).
