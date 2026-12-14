import { useApp, useObservable } from "@lydie/plugin-api";

import { chatIdOf } from "./chat.ts";

export function ChatTabTitle({ path }: { path: string }) {
  const agents = useApp().services?.agents;
  const chats = useObservable(agents?.chats);
  const chatId = chatIdOf(path);
  const title = chats?.find((chat) => chat.id === chatId)?.title;
  return <span className="truncate">{title ?? "Chat"}</span>;
}
