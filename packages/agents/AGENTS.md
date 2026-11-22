# AGENTS.md - @lydie/agents

Chats with coding agents: starts an agent the person has installed (Claude Code, Codex, Gemini CLI,
OpenCode) as a process of its own, speaks the Agent Client Protocol (ACP) to it on stdin/stdout, and
keeps one chat per page. Node only, except `./service`. Licence: AGPL-3.0-only.

Lydie never talks to a model provider. An agent signs in by itself: with the account or
subscription the person uses it with in a terminal, or with an API key the shell passes in its
environment. What the agent does to the workspace goes through an MCP server the host gives it, so
every change is an operation by an agent actor, in a history session that can be undone.

## May depend on

`@lydie/platform` (`defineService`). `client/scripts/check-boundaries.ts` is authoritative. No
external dependencies: the ACP SDK is not used (its wire format is a line of JSON-RPC 2.0 per
message, `src/acp.ts`).

## Public API

`@lydie/agents` (`src/index.ts`, Node):

```ts
createAgentManager({ client: { name, version }, cwd(docId), agents?, env?, key?(agentId),
  idleMs? (15 min), startTimeoutMs? (3 min) }): AgentManager
AgentManager { agents() → AgentInfo[], state(docId), subscribe(docId, listener) → off,
  send(host, { docId, agentId, text }), cancel(docId), permit(docId, requestId, optionId | null),
  closeWorkspace(key), closeAll() }
ChatHost { key, workspace, transcript(docId), append(docId, markdown), mcp(docId) → ChatMcp,
  changes(listener(WorkspaceChange { sessionId, docId, change })) → off }
//   what a chat needs from the workspace its page is in; the shell builds it from a vault
ChatMcp { url, token, sessions(), close() }   // the MCP server one chat's agent connects to
BUILT_IN_AGENTS, AgentDef { id, name, command, args, env?, keyEnv, signIn }
terminalEnv()   // process.env with the login shell's PATH (an app started from the Dock has none)
quoteMessage(text), preamble({ workspace, docId, earlier })
```

`@lydie/agents/service` (`src/service.ts`, no Node; the web bundle imports it): `agentsService`
("lydie-agents"), `AgentsServiceContract` (requests `agents`, `state`, `send`, `cancel`, `permit`,
`setKey`; stream `chat`), `ChatState`, `AgentInfo`, `idleChat(docId)`. `@lydie/plugin-api` repeats
these types as `AgentsApi` (it cannot import this package); keep the two in step.

## How a chat runs

- `send` appends the message to the page as a block quote, then starts the turn. The first
  message starts the agent: `initialize` (protocol version 1; no file or terminal capabilities),
  the host's MCP server, `session/new` with it (`type: "http"`, a bearer header). An agent that
  does not take HTTP MCP servers is refused: it could not reach the workspace.
- The agent's working directory is an empty one the host makes (`cwd`), not the folder: it reaches
  the notes through MCP, where its writes are recorded, shown as suggestions and undoable.
- `session/update`: message chunks collect in `ChatState.text` (listeners hear of it at most every
  40 ms); a tool call first moves the text so far into the page (`append`), as does the end of
  the turn. Claude Code's adapter sends a whole reply's chunks at once, at its end.
- Tool calls are `ChatState.tools`, kept after the turn until the next message, with
  `ChatState.turn` (when it started and ended). A call has `name` (`toolName`: Lydie's tool
  without the server prefix agents add, "mcp__lydie__create_doc" → `create_doc`) and `subject`
  (`toolSubject`: the `title`, `query` or `name` of its input). Input arrives a field at a time,
  so a `create_doc` call names its page seconds before the page exists.
- `ChatState.pages`: the pages the turn changed, from `ChatHost.changes` (the workspace's events),
  kept when the change's session is one of the chat's MCP sessions. The chat's own page is left
  out; a page it made stays "created" when it edits it again.
- `session/request_permission` becomes `ChatState.permission` (one at a time, the agent's own
  options); `permit` answers it. `cancel` answers every open one "cancelled" and sends
  `session/cancel`.
- A new agent process (the first message, after an idle stop, a crash, the app restarting, another
  agent picked) gets a preamble before the message: where it is, and the page as it is now, so the
  conversation carries on. Sessions are not resumed with `session/load`.
- `ChatState.sessionIds`: the MCP sessions seen on the chat's server, which are the history
  sessions `history.undoSession` takes.
- Errors are `ChatState.error` with a kind: `not-installed` (the command is not on the PATH),
  `auth` (ACP's -32000: the message says how to sign in), `failed`.

## Rules

- Nothing here knows Electron, the database or the runtime: the host passes them in as `ChatHost`.
- An API key is read when a process starts and goes into that process's environment only; it is
  never part of `AgentInfo` or `ChatState`.
- Agents started with `npx` run the newest published version of their ACP adapter.

## Tests

`bun --filter=@lydie/agents run test`: the manager against `test/fake-agent.ts`, a scripted ACP
agent run with Bun (streaming, tool calls, permissions, cancelling, a crash, not signed in, not
installed, a page written through MCP: `write <title>` makes a real `create_doc` call). The desktop app's `src/main/agents.test.ts` and `e2e/chat.e2e.ts` use the same agent.
