# AGENTS.md - @lydie/agents

Chats with coding agents: starts an agent the person has installed (Claude Code, Codex, Gemini CLI,
OpenCode) as a process of its own, speaks the Agent Client Protocol (ACP) to it on stdin/stdout, and
keeps the workspace's chats. Node only, except `./service`. Licence: AGPL-3.0-only.

Lydie never talks to a model provider. An agent signs in by itself, with the account or
subscription the person uses it with in a terminal; Lydie takes and keeps no API key. What the agent does to the workspace goes through an MCP server the host gives it, so
every change is an operation by an agent actor, in a history session that can be undone.

A chat is not a page. It is a record of its own (`ChatRecord`: id, title, the agent it last ran
with, its messages), kept by a `ChatStore` the host provides: not in the workspace's folder, its
database or its sync.

## May depend on

`@lydie/platform` (`defineService`). `scripts/check-boundaries.ts` is authoritative. No
external dependencies: the ACP SDK is not used (its wire format is a line of JSON-RPC 2.0 per
message, `src/acp.ts`).

## Public API

`@lydie/agents` (`src/index.ts`, Node):

```ts
createAgentManager({ client: { name, version }, cwd(chatId), agents?, env?,
  optionsCache? { read(), write(all) }, idleMs? (15 min), startTimeoutMs? (3 min) }): AgentManager
AgentManager { agents() → AgentInfo[],
  installed() → ids,   // the agents whose command is on the PATH; nothing else is looked at
  chats(host) → ChatSummary[], subscribeChats(host, listener) → off,
  create(host, { agentId, options? }) → ChatSummary, rename(host, chatId, title),
  remove(host, chatId), setOption(host, chatId, optionId, value),
  messages(host, chatId) → ChatMessage[], subscribeMessages(host, chatId, listener) → off,
  state(chatId), subscribe(chatId, listener) → off,
  send(host, { chatId, agentId, text }), cancel(chatId), permit(chatId, requestId, optionId | null),
  closeWorkspace(key), closeAll() }
ChatHost { key, workspace, store: ChatStore, mcp(chatId) → ChatMcp,
  changes(listener(WorkspaceChange { sessionId, docId, change })) → off }
//   what chats need from their workspace; the shell builds it from a vault
ChatStore { list() → ChatRecord[], write(record), remove(id) }
createFileChatStore(dir)   // one JSON file per chat (mode 0600), written through a temp file
ChatMcp { url, token, sessions(), close() }   // the MCP server one chat's agent connects to
BUILT_IN_AGENTS, AgentDef { id, name, command, args, detect?, env?, signIn }
//   detect: the command that tells the person has the agent, where `command` only fetches it (npx)
terminalEnv()   // process.env with the login shell's PATH (an app started from the Dock has none)
chatTitle(message), NEW_CHAT_TITLE, preamble({ workspace, earlier: ChatMessage[] })
```

`@lydie/agents/service` (`src/service.ts`, no Node; the web bundle imports it): `agentsService`
("lydie-agents"), `AgentsServiceContract` (requests `agents`, `installed`, `chats`, `create`, `rename`,
`remove`, `messages`, `state`, `send`, `cancel`, `permit`; streams `chats`, `chat`,
`messages`), `idleChat(chatId)`, and the chat types (`ChatState`, `ChatMessage`, `ChatSummary`,
`AgentInfo`, …), which live in `@lydie/platform` (`src/agents.ts`) so that `@lydie/plugin-api`'s
`AgentsApi` uses the same ones.

## How a chat runs

- A workspace's chats are read from its store once (`workspaceOf`) and kept in memory; every
  change is written back at once. The list is newest first by its last message.
- `send` adds the person's message to the chat (the first one names the chat, `chatTitle`), then
  starts the turn. The first message starts the agent: `initialize` (protocol version 1; no file
  or terminal capabilities), the host's MCP server, `session/new` with it (`type: "http"`, a
  bearer header). An agent that does not take HTTP MCP servers is refused: it could not reach
  the workspace.
- The agent's working directory is an empty one the host makes (`cwd`), not the folder: it reaches
  the notes through MCP, where its writes are recorded, shown as suggestions and undoable.
- `session/update`: message chunks collect in `ChatState.text` (listeners hear of it at most every
  40 ms); a tool call first makes the text so far a message of the chat (`flush`: the message
  is added before `text` is emptied), as does the end of the turn. Claude Code's adapter sends a
  whole reply's chunks at once, at its end.
- Tool calls are `ChatState.tools`, kept after the turn until the next message, with
  `ChatState.turn` (when it started and ended). A call has `name` (`toolName`: Lydie's tool
  without the server prefix agents add, "mcp__lydie__create_doc" → `create_doc`) and `subject`
  (`toolSubject`: the `title`, `query` or `name` of its input). Input arrives a field at a time,
  so a `create_doc` call names its page seconds before the page exists.
- When a turn ends, its steps are kept with the chat as `ChatMessage.work` on the turn's last
  message (`keepWork`; a message without text when the turn ended on a step, which the preamble
  leaves out). A step that had not finished counts as failed.
- `ChatState.pages`: the pages the turn changed, from `ChatHost.changes` (the workspace's events),
  kept when the change's session is one of the chat's MCP sessions. A page it made stays
  "created" when it edits it again.
- **Models.** An agent says what it lets a chat choose in `session/new` (`configOptions`;
  `chatOptions` keeps the ones with a list: Claude Code's `model` and `thought_level`). They are
  `AgentInfo.options`, the agent's defaults as it last reported them, kept in `optionsCache`
  between runs so a model can be picked before the agent has started. A chat's own choices are
  `ChatRecord.options`: applied when its agent starts (`session/set_config_option` for each that
  differs from the default and is still offered) and at once when changed while it runs.
- A tool call that names a page by id has `docId` (`toolDocId`), so whoever shows it can say
  which page.
- A page added to a collection (`WorkspaceChange.rowOf`, which the host sets) counts on the
  collection's entry (`ChatPage.rows`) and is no page of its own in `pages`, nor is what the
  turn then does to it.
- **Mentions.** `send({ mentions })` takes the pages (and sections) the message points at with
  "@". The message is kept as written, with `ChatMessage.mentions`; the agent's prompt gets a
  note after it naming each page's id (`mentionsNote`).
- `ChatState.usage` is the agent's `usage_update` (`used` of `size` tokens of context);
  `AgentInfo.account` is the label of the active account in its `auth/status_update` ("Claude
  Max"): the plan's name only, never an email address.
- `session/request_permission` becomes `ChatState.permission` (one at a time, the agent's own
  options); `permit` answers it. `cancel` answers every open one "cancelled" and sends
  `session/cancel`; a permission asked after that is answered "cancelled" at once. A turn
  cancelled (or whose workspace closed) before its prompt went out never sends it, and one
  cancelled before its agent started starts none.
- A chat's phase (`idle`, `starting`, `working`, `waiting`, `closed`) changes only in `move`,
  which refuses events the phase does not take; `ChatState.status` is its projection. Each turn
  is an object its async work holds and re-checks after every wait.
- A new agent process (the first message, after an idle stop, a crash, the app restarting, another
  agent picked) gets a preamble before the message: where it is, and what was said so far (the
  newest 24,000 characters), so the conversation carries on. Sessions are not resumed with
  `session/load`.
- `ChatState.sessionIds`: the MCP sessions seen on the chat's server, which are the history
  sessions `history.undoSession` takes.
- Errors are `ChatState.error` with a kind: `not-installed` (the command is not on the PATH),
  `auth` (ACP's -32000: the message says how to sign in), `failed`.

## Starting an agent's process (`src/command.ts`)

- `resolveCommand` looks the command up on the PATH of the agent's environment before anything
  starts; nothing found is `not-installed`. On macOS and Linux that is an executable file;
  `terminalEnv` puts the login shell's PATH (`$SHELL -ilc`) in front, the same on both.
- Windows: `terminalEnv` is `process.env` as it is (a GUI app there gets the user's PATH). Names
  are tried with each PATHEXT extension (`npx` → `npx.cmd`), `Path`/`PATHEXT` in any case. npm
  installs (`npx`, `claude`, `codex`, `gemini`) are `.cmd` shims, which `spawn` cannot start
  without a shell, so `launchFor` runs a `.cmd`/`.bat` as `cmd.exe /d /s /c "…"` with
  `windowsVerbatimArguments` and every argument quoted and caret-escaped (twice: a shim's `%*` is
  parsed again), as cross-spawn does. `.ps1` scripts are not started (not in PATHEXT). No
  console window (`windowsHide`).
- Stopping kills the whole tree: on macOS and Linux the agent is its own process group
  (`detached`) and gets SIGTERM as a group (npx starts the adapter as its child); on Windows,
  `taskkill /pid <pid> /T /F`.

## Rules

- Nothing here knows Electron, the database or the runtime: the host passes them in as `ChatHost`.
- Agents started with `npx` run the exact ACP adapter version in `ADAPTER_VERSIONS` (`src/agents.ts`),
  never the newest published one. Bump a version there on purpose, after reading what changed.

## Tests

`bun --filter=@lydie/agents run test`: command resolution with fake Windows PATHs and cmd
escaping (`command.test.ts`), the file store, and the manager against
`test/fake-agent.ts`, a scripted ACP agent run with Bun (`rewrite @Page` edits the page it is pointed at; chats listed, renamed, removed and still
there after a restart; streaming, tool calls, permissions, cancelling, a crash, not signed in, not
installed, a page written through MCP: `write <title>` makes a real `create_doc` call). The desktop app's `src/main/agents.test.ts` and `e2e/chat.e2e.ts` use the same agent.
