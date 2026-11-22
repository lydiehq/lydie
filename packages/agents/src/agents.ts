// The agents Lydie knows how to start. Each speaks the Agent Client Protocol on stdin/stdout and
// signs in by itself (an account, a subscription or an API key in its environment), so Lydie
// never talks to a model provider. Commands follow the ACP registry
// (https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json).

export type AgentDef = {
  id: string;
  name: string;
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
  // The environment variable it reads an API key from, when the person stores one in Lydie.
  keyEnv: string | null;
  // How to sign in with an account instead; shown when the agent says it is not signed in.
  signIn: string;
};

export const BUILT_IN_AGENTS: readonly AgentDef[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    command: "npx",
    args: ["-y", "@agentclientprotocol/claude-agent-acp"],
    keyEnv: "ANTHROPIC_API_KEY",
    signIn: "Run `claude` in a terminal and sign in with your Claude account, or add an API key.",
  },
  {
    id: "codex",
    name: "Codex",
    command: "npx",
    args: ["-y", "@agentclientprotocol/codex-acp"],
    keyEnv: "OPENAI_API_KEY",
    signIn:
      "Run `codex login` in a terminal and sign in with your ChatGPT account, or add an API key.",
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    command: "npx",
    args: ["-y", "@google/gemini-cli", "--acp"],
    keyEnv: "GEMINI_API_KEY",
    signIn: "Run `gemini` in a terminal and sign in with your Google account, or add an API key.",
  },
  {
    id: "opencode",
    name: "OpenCode",
    command: "opencode",
    args: ["acp"],
    keyEnv: null,
    signIn: "Run `opencode auth login` in a terminal and connect a provider.",
  },
];
