import { ActorAvatar, formatDateTime, usePeople } from "@lydie/plugin-api";
import type {
  CommentsAction,
  CommentsField,
  CommentsState,
  CommentsThread,
} from "@lydie/plugin-api/screens";
import {
  Button,
  CheckRegular,
  DeleteRegular,
  Pencil2Regular,
  StreamingMarkdown,
  TextArea,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { avatarOf } from "./people.ts";
import { takeFocus } from "./take-focus.ts";

// A text field that sends on Mod+Enter; Escape cancels.
export function Composer({
  field,
  autoFocus,
  rows = 2,
  buttons = "typing",
  onType,
  onSubmit,
  onCancel,
}: {
  field: CommentsField;
  autoFocus?: boolean;
  // Lines the field starts with (a reply: one, so a card stays compact).
  rows?: number;
  // A new comment shows Cancel and its button at once; a reply once something is typed.
  buttons?: "always" | "typing";
  onType: (text: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!autoFocus || !el) return;
    el.setSelectionRange(el.value.length, el.value.length);
    return takeFocus(el);
  }, [autoFocus]);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSubmit();
    } else if (event.key === "Escape" && onCancel) {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <TextArea
        ref={ref}
        aria-label={field.label}
        placeholder={field.label}
        size="sm"
        rows={rows}
        value={field.text}
        onChange={(event) => onType(event.target.value)}
        onKeyDown={onKeyDown}
        className="text-sm"
      />
      {(field.text.trim() || buttons === "always") && (
        <div className="flex items-center justify-end gap-1.5">
          {onCancel && (
            <Button size="xs" variant="ghost" onPress={onCancel}>
              Cancel
            </Button>
          )}
          <Button
            size="xs"
            isDisabled={!field.canSend && !field.busy}
            isPending={field.busy}
            onPress={onSubmit}
          >
            {field.button}
          </Button>
        </div>
      )}
    </div>
  );
}

// At the card's size, with the line breaks a person typed.
const PROSE =
  "[--editor-block-padding-x:0px] [--editor-font-size:14px] [&_p]:whitespace-pre-line [&_li]:whitespace-pre-line";

type Said = Pick<
  CommentsThread,
  "id" | "by" | "author" | "when" | "at" | "text" | "canEdit" | "edit" | "canDelete"
>;
type MessageProps = {
  said: Said;
  clamp?: boolean;
  // Beside the button that deletes it.
  actions?: ReactNode;
  dispatch: (action: CommentsAction) => void;
};

// One message: the avatar in a column joined to the next message by a hairline, as in the
// activity log, then who and when, then what they said.
function Message({ said, clamp, actions, dispatch }: MessageProps) {
  const members = usePeople();
  return (
    <li className="group/message grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2">
      <div className="relative flex justify-center">
        <div
          aria-hidden
          className="absolute top-6 -bottom-2 left-1/2 w-px -translate-x-1/2 bg-gray-950/10 group-last/message:hidden"
        />
        <div className="relative flex size-5 items-center justify-center">
          <ActorAvatar avatar={avatarOf(said.author, members)} />
        </div>
      </div>
      <div className="min-w-0 pb-3 group-last/message:pb-0">
        <div className="flex min-h-5 items-center gap-1.5">
          <p className="flex min-w-0 grow items-baseline gap-1.5 text-xs">
            <span className="min-w-0 truncate font-medium text-gray-900">{said.by}</span>
            <time
              {...(said.at ? { dateTime: said.at, title: formatDateTime(said.at) } : {})}
              className="shrink-0 text-gray-500"
            >
              {said.when}
            </time>
          </p>
          <div className="flex shrink-0 items-center">
            {actions}
            {said.canEdit && (
              <Button
                size="icon-2xs"
                variant="ghost"
                className="text-gray-500"
                aria-label="Edit"
                onPress={() => dispatch({ type: "editComment", comment: said.id })}
              >
                <Pencil2Regular />
              </Button>
            )}
            {said.canDelete && (
              <Button
                size="icon-2xs"
                variant="ghost"
                className="text-gray-500"
                aria-label="Delete"
                onPress={() => dispatch({ type: "deleteComment", comment: said.id })}
              >
                <DeleteRegular />
              </Button>
            )}
          </div>
        </div>
        {said.edit ? (
          <div className="mt-1">
            <Composer
              field={said.edit}
              autoFocus
              buttons="always"
              onType={(text) => dispatch({ type: "typeEdit", comment: said.id, text })}
              onSubmit={() => dispatch({ type: "saveEdit", comment: said.id })}
              onCancel={() => dispatch({ type: "cancelEdit", comment: said.id })}
            />
          </div>
        ) : (
          <div className={`mt-0.5 break-words ${clamp ? "line-clamp-3" : ""}`}>
            <StreamingMarkdown streaming={false} className={PROSE}>
              {said.text}
            </StreamingMarkdown>
          </div>
        )}
      </div>
    </li>
  );
}

type Props = {
  // Open: every reply, the reply field and what can be done. Closed: what was said, in short.
  thread: CommentsState["threads"][number];
  resolved: boolean;
  dispatch: (action: CommentsAction) => void;
  onClose?: () => void;
};

// One thread: what was said and the replies, as a little timeline.
export function ThreadCard({ thread, resolved, dispatch, onClose }: Props) {
  const { open, reply, resolve } = thread;
  return (
    <article
      aria-label={`Comment by ${thread.by}`}
      data-testid="thread"
      data-open={open || undefined}
      className="group/card flex flex-col gap-2 text-sm"
    >
      {(thread.passageGone || resolved) && thread.passage && (
        <p className="border-l-2 border-gray-950/10 pl-2 text-xs text-gray-500">
          <span className="line-clamp-2">{thread.passage}</span>
          {thread.passageGone && !resolved && (
            <span className="mt-0.5 block">No longer in the page</span>
          )}
        </p>
      )}
      <ol aria-label="Messages" className="flex flex-col">
        <Message
          said={thread}
          clamp={!open}
          dispatch={dispatch}
          actions={
            resolve && (
              <Button
                size="icon-2xs"
                variant="ghost"
                className="text-gray-500"
                aria-label={resolve}
                aria-pressed={resolved}
                onPress={() => dispatch({ type: "resolveThread", thread: thread.id })}
              >
                <CheckRegular />
              </Button>
            )
          }
        />
        {thread.replies.map((each) => (
          <Message key={each.id} said={each} dispatch={dispatch} />
        ))}
      </ol>
      {thread.replyCount && <p className="pl-7 text-xs text-gray-500">{thread.replyCount}</p>}
      {reply && (
        <Composer
          field={reply}
          rows={1}
          onType={(text) => dispatch({ type: "typeComment", thread: thread.id, text })}
          onSubmit={() => dispatch({ type: "sendComment", thread: thread.id })}
          {...(onClose ? { onCancel: onClose } : {})}
        />
      )}
    </article>
  );
}
