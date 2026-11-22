# AGENTS.md - @lydie/plugin-chats

Built-in plugin: chats with agents. A chat is a conversation with a coding agent that runs on this
computer and works on the workspace through Lydie's MCP tools. It is not a page: it has no body
and no properties, it is not in the document tree, and the shell keeps it apart from the notes.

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

- **The sidebar's "Chats" section** (`Sidebar.tsx`, order 20: under the documents, above the
  trash): the workspace's chats, newest first, six shown and the rest behind "Show all"; "+" beside
  the title and "New chat" in the palette (`chats.new`) start one. A row's context menu opens it
  in a new tab or deletes it. Without `app.services.agents` (the web app, a cloud workspace) the
  section is not there.
- **A chat's tab** (`ChatView.tsx`, `/chats/<id>`): the title (editable), what was said (the
  person's messages as bubbles on the right, the agent's as Markdown), the turn, and the box to
  write to it (Enter sends, Shift+Enter a new line; the draft is tab state). The box's menu picks
  the agent for the next message; "Stop" cancels the turn; "Undo its changes" runs
  `history.undoSession` for the chat's sessions; "Delete chat" asks first.
- **Save as page** (the chat's tab, a row's context menu, `chats.saveAsPage` in the palette):
  `doc.create` at the top of the workspace with the chat's title and what was said as Markdown
  (`chatMarkdown`: the person's messages as block quotes, the agent's as they are), opened in a
  new tab. A copy: the chat stays, and the page is the person's to edit.
- **The turn** (`present.ts`): while the agent works and has nothing to say, one line with a light
  running over it names the step it is on (`WorkStatus`, `workingLabel`: "Writing “Trip to
  Lisbon”", "Searching for “rent”"; Lydie's tools in plain words, other tools by the agent's own
  title). Once it writes, the steps fold into "Worked for 14 s · 5 steps" (a `<details>`), and
  after the turn the pages it changed are links ("Wrote Trip to Lisbon").
- **The reply** is Markdown set like a page (`StreamingMarkdown`, @pierre/words), written out at
  an even pace (`smooth.ts`: at least 90 characters a second, a backlog worked off in a sixth of
  a second, never half a word). A message that arrives while the chat is open is written out
  that way even when it came whole (Claude Code sends replies whole), carrying on from what was
  already shown as it streamed (`shownOfReply`); messages from before are shown at once.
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
- **Settings → Chats**: the agents, how each signs in, and an API key for those that take one
  (kept in the keychain by the shell; only "a key is stored" comes back).

## Not done

Chats in cloud workspaces and on the web, chats that sync between devices, attaching pages to a
message (`@`), choosing a model, several agents on one task, a dot in the sidebar for a chat whose
agent is working. The pane that opens beside the chat appears at once (its content glides in;
the layout has no animation).
