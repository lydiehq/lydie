// The agents Lydie knows how to start. Each speaks the Agent Client Protocol on stdin/stdout and
// signs in by itself (the account or subscription the person uses it with), so Lydie never talks
// to a model provider and holds no key. Commands follow the ACP registry
// (https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json).

export type AgentDef = {
  id: string;
  name: string;
  command: string;
  args: readonly string[];
  // The command that tells whether the person has the agent, when `command` only fetches it
  // (`npx` is there without Claude Code).
  detect?: string;
  env?: Readonly<Record<string, string>>;
  // How to sign in; shown when the agent says it is not signed in.
  signIn: string;
};

// The exact ACP adapter versions `npx` starts. Without a version, the next chat would run whatever
// was published last, with the person's privileges: bump one on purpose, after reading its changes.
export const ADAPTER_VERSIONS = {
  "@agentclientprotocol/claude-agent-acp": "0.114.0",
  "@agentclientprotocol/codex-acp": "2.13.0",
  "@google/gemini-cli": "0.72.0",
} as const;

const npx = (pkg: keyof typeof ADAPTER_VERSIONS, ...rest: string[]) => [
  "-y",
  `${pkg}@${ADAPTER_VERSIONS[pkg]}`,
  ...rest,
];

export const BUILT_IN_AGENTS: readonly AgentDef[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    command: "npx",
    args: npx("@agentclientprotocol/claude-agent-acp"),
    detect: "claude",
    signIn: "Run `claude` in a terminal and sign in with your Claude account.",
  },
  {
    id: "codex",
    name: "Codex",
    command: "npx",
    args: npx("@agentclientprotocol/codex-acp"),
    detect: "codex",
    signIn: "Run `codex login` in a terminal and sign in with your ChatGPT account.",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "npx",
    args: npx("@google/gemini-cli", "--acp"),
    detect: "gemini",
    signIn: "Run `gemini` in a terminal and sign in with your Google account.",
  },
  {
    id: "opencode",
    name: "OpenCode",
    command: "opencode",
    args: ["acp"],
    signIn: "Run `opencode auth login` in a terminal and connect a provider.",
  },
];
