/* oxlint-disable jsx-a11y/prefer-tag-over-role -- the "@" list is an ARIA listbox the field drives with the keyboard */
// The box a message to an agent is written in: the text, which agent and model it goes to, and
// Send (or Stop while the agent works). The same box on the home page, in a chat's tab and in a
// docked chat.
import type { AgentInfo, ChatMention, ChatOption } from "@lydie/plugin-api/hosted";
import {
  ArrowUpRegular,
  Button,
  GlideBox,
  GlideContent,
  Select,
  SelectItem,
} from "@lydie/plugin-api/ui";
import { useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";

import { insertMention, mentionQuery } from "./mentions.ts";
import type { MentionItem } from "./mentions.ts";

// Pages the message can point at with "@": what to offer for what was typed, and the ones
// picked so far.
export type Mentioning = {
  items: (query: string) => Promise<MentionItem[]>;
  value: ChatMention[];
  onChange: (mentions: ChatMention[]) => void;
};

// The list "@" opens: where the "@" is, and what it offers.
type Menu = { start: number; items: MentionItem[]; active: number };

// The fields' raised look: a hairline and a soft layered drop.
const BOX = "relative rounded-xl surface-depth bg-elevated";
const ROUND = "shrink-0 rounded-full [--button-radius:9999px]";

// What an agent offers that the box shows a menu for.
const SHOWN_OPTIONS = new Set(["model"]);

export const shownOptions = (agent: AgentInfo | undefined): ChatOption[] =>
  (agent?.options ?? []).filter((option) => option.category && SHOWN_OPTIONS.has(option.category));

type Props = {
  // Boxes with the same id are one box: when a page with one gives way to another with it
  // (the home page to the chat it started), the box glides from its old place to its new one.
  glideId?: string;
  // Which of the box's places this is, when it has a `glideId`.
  place?: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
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
  mentioning?: Mentioning;
};

export function Composer({
  glideId,
  place = "",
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
  mentioning,
}: Props) {
  const agent = agents.find((a) => a.id === agentId);
  const name = agent?.name ?? "Agent";
  const [menu, setMenu] = useState<Menu | null>(null);
  // The newest lookup wins: an answer to what was typed before is dropped.
  const lookup = useRef(0);
  const own = useRef<HTMLTextAreaElement | null>(null);
  const area = fieldRef ?? own;

  // Opens, updates or closes the "@" list for where the caret is now.
  const track = (value: string, caret: number) => {
    const typing = mentioning ? mentionQuery(value.slice(0, caret), mentioning.value) : null;
    const turn = ++lookup.current;
    if (!typing || !mentioning) {
      setMenu(null);
      return;
    }
    void mentioning.items(typing.query).then((items) => {
      if (turn !== lookup.current) return;
      setMenu(items.length > 0 ? { start: typing.start, items, active: 0 } : null);
    });
  };

  const pick = (item: MentionItem) => {
    const field = area.current;
    if (!menu || !mentioning || !field) return;
    const { id, title, heading } = item;
    const mention: ChatMention = heading ? { id, title, heading } : { id, title };
    const next = insertMention(text, menu.start, field.selectionStart, mention);
    onText(next.text);
    mentioning.onChange([...mentioning.value, mention]);
    lookup.current++;
    setMenu(null);
    // The caret goes after the mention, once the new text is in the field.
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(next.caret, next.caret);
    });
  };

  // The list takes the arrow keys, Enter, Tab and Escape while it is open.
  const menuKey = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!menu) return false;
    const { key } = event;
    if (key === "ArrowDown" || key === "ArrowUp") {
      const step = key === "ArrowDown" ? 1 : -1;
      const count = menu.items.length;
      setMenu({ ...menu, active: (menu.active + step + count) % count });
    } else if (key === "Enter" || key === "Tab") {
      pick(menu.items[menu.active]!);
    } else if (key === "Escape") {
      lookup.current++;
      setMenu(null);
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  const form = (
    <form
      aria-label={`Message ${name}`}
      className="relative flex flex-col gap-1 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSend();
      }}
    >
      {menu && (
        <div
          role="listbox"
          aria-label="Mention a page"
          className="absolute bottom-full left-0 z-20 mb-1.5 flex max-h-72 w-80 max-w-full animate-in flex-col overflow-y-auto rounded-lg bg-elevated p-1 shadow-popover animation-duration-150 fade-in slide-in-from-bottom-1 motion-reduce:animate-none"
        >
          {menu.items.map((item, index) => (
            <div
              key={`${item.id}#${item.heading ?? ""}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === menu.active}
              className={`flex cursor-default items-baseline gap-2 rounded-md px-2 py-1 text-[0.8125rem] ${
                index === menu.active ? "bg-gray-950/6 text-gray-950" : "text-gray-700"
              } ${item.heading ? "pl-5" : "font-medium"}`}
              // Before the field loses the focus, so the caret is still where the "@" is.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(item);
              }}
              onMouseEnter={() => setMenu({ ...menu, active: index })}
            >
              <span className="truncate">{item.heading ?? item.title}</span>
              <span className="ml-auto shrink-0 text-xs font-normal text-gray-400">
                {item.heading ? item.title : item.from === "open" ? "Open" : ""}
              </span>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={area}
        aria-label="Message"
        rows={1}
        value={text}
        onChange={(event) => {
          onText(event.target.value);
          track(event.target.value, event.target.selectionStart);
        }}
        onClick={(event) => track(text, event.currentTarget.selectionStart)}
        onBlur={() => {
          lookup.current++;
          setMenu(null);
        }}
        onKeyDown={(event) => {
          if (menuKey(event)) return;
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
          <Button
            size="icon-sm"
            variant="secondary"
            tooltip="Stop"
            aria-label="Stop"
            className={ROUND}
            onPress={onStop}
          >
            <span aria-hidden className="size-2.5 rounded-[2px] bg-current" />
          </Button>
        ) : (
          <Button
            size="icon-sm"
            variant="primary"
            type="submit"
            tooltip="Send"
            aria-label="Send"
            className={ROUND}
            isDisabled={!text.trim() || sending}
          >
            <ArrowUpRegular />
          </Button>
        )}
      </div>
    </form>
  );
  if (!glideId) return <div className={BOX}>{form}</div>;
  return (
    <GlideBox glideId={glideId} place={place} radius={12} className={BOX}>
      <GlideContent>{form}</GlideContent>
    </GlideBox>
  );
}
