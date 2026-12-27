import type { AgentsApi, ChatMention } from "@lydie/plugin-api/hosted";

// A chat made for a first message whose send has not gone through yet.
export type Started = { agentId: string; chatId: string };

// Makes the chat (unless `started` is one for this agent) and sends the first message. The chat
// is handed to `onCreated` as soon as it exists, so a retry after a failed send reuses it instead
// of leaving an empty chat behind and making another.
export async function startChat(
  agents: AgentsApi,
  input: {
    started: Started | null;
    onCreated: (started: Started) => void;
    agentId: string;
    options: Record<string, string>;
    text: string;
    mentions: ChatMention[];
  },
): Promise<string> {
  const { agentId } = input;
  let chatId = input.started?.agentId === agentId ? input.started.chatId : null;
  if (!chatId) {
    chatId = (await agents.create(agentId, input.options)).id;
    input.onCreated({ agentId, chatId });
  }
  await agents.send({ chatId, agentId, text: input.text, mentions: input.mentions });
  return chatId;
}
