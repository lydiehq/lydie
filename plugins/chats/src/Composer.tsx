// The box a message to an agent is written in: the text, which agent and model it goes to, and
// Send (or Stop while the agent works). The same box on the home page, in a chat's tab and in a
// docked chat.
import type { AgentInfo, ChatOption } from "@lydie/plugin-api/hosted";
import { Button, Select, SelectItem } from "@lydie/plugin-api/ui";
import type { ReactNode, Ref } from "react";

// What an agent offers that the box shows a menu for.
const SHOWN_OPTIONS = new Set(["model"]);

export const shownOptions = (agent: AgentInfo | undefined): ChatOption[] =>
  (agent?.options ?? []).filter((option) => option.category && SHOWN_OPTIONS.has(option.category));

type Props = {
  // On the form: for whoever moves the box (the home page's becomes the chat's).
  boxRef?: Ref<HTMLFormElement>;
  fieldRef?: Ref<HTMLTextAreaElement>;
  agents: AgentInfo[];
  agentId: string;
  onAgent: (agentId: string) => void;
  // What was chosen of what the agent offers (`ChatOption.id` → value).
  chosen: Record<string, string>;
  onOption: (optionId: string, value: string) => void;
  text: string;
  onText: (text: string) => void;
  onSend: () => void;
  // The agent is working: Stop takes Send's place.
  busy?: boolean;
  onStop?: () => void;
  sending?: boolean;
  placeholder: string;
  // Fewer controls and less room (a docked chat).
  compact?: boolean;
  // Between the menus and Send.
  children?: ReactNode;
};

export function Composer({
  boxRef,
  fieldRef,
  agents,
  agentId,
  onAgent,
  chosen,
  onOption,
  text,
  onText,
  onSend,
  busy = false,
  onStop,
  sending = false,
  placeholder,
  compact = false,
  children,
}: Props) {
  const agent = agents.find((a) => a.id === agentId);
  const name = agent?.name ?? "Agent";
  return (
    <form
      ref={boxRef}
      data-chat-box=""
      aria-label={`Message ${name}`}
      className="flex flex-col gap-1 rounded-xl border border-gray-950/10 bg-elevated p-2 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      <textarea
        ref={fieldRef}
        aria-label="Message"
        rows={1}
        value={text}
        onChange={(event) => onText(event.target.value)}
        onKeyDown={(event) => {
          // Enter sends; Shift+Enter makes a new line. Not while an input method composes.
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onSend();
        }}
        placeholder={placeholder}
        className={`resize-none [field-sizing:content] px-1.5 py-1.5 text-sm text-gray-900 outline-none placeholder:text-gray-400 ${
          compact ? "max-h-32 min-h-8" : "max-h-48 min-h-9"
        }`}
      />
      <div className="flex min-w-0 items-center gap-1">
        {/* The menus give way (their labels are cut) before Send does. */}
        <div className="flex min-w-0 shrink items-center gap-1 overflow-hidden [&_button]:min-w-0 [&_button]:max-w-44 [&_button>span]:truncate">
          <Select
            aria-label="Agent"
            variant="ghost"
            size="xs"
            className="min-w-0"
            selectedKey={agentId}
            isDisabled={busy}
            onSelectionChange={(key) => onAgent(String(key))}
          >
            {agents.map((a) => (
              <SelectItem key={a.id} id={a.id}>
                {a.name}
              </SelectItem>
            ))}
          </Select>
          {shownOptions(agent).map((option) => (
            <Select
              key={option.id}
              aria-label={option.name}
              variant="ghost"
              size="xs"
              className="min-w-0"
              selectedKey={chosen[option.id] ?? option.value}
              onSelectionChange={(key) => onOption(option.id, String(key))}
            >
              {option.choices.map((choice) => (
                <SelectItem key={choice.value} id={choice.value}>
                  {choice.name}
                </SelectItem>
              ))}
            </Select>
          ))}
          {children}
        </div>
        <span className="grow" />
        {busy && onStop ? (
          <Button size="sm" variant="secondary" className="shrink-0" onPress={onStop}>
            Stop
          </Button>
        ) : (
          <Button
            size="sm"
            variant="primary"
            type="submit"
            className="shrink-0"
            isDisabled={!text.trim() || sending}
          >
            Send
          </Button>
        )}
      </div>
    </form>
  );
}
