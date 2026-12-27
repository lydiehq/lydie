import type { Names } from "../collection/values.ts";
import { ago } from "../pages/ago.ts";
import type { Clock } from "../pages/ago.ts";
import { authorName } from "../pages/people.ts";
import { createScreen } from "../screen.ts";
import type { LiveEntry, Screen } from "../screen.ts";
import type { InboxAction, InboxEffect, InboxState } from "./contract.ts";
import type { Inbox, InboxItem, InboxNews } from "./news.ts";

export type InboxContext = {
  me: string | null;
  names: Names;
  // Whether this device is told of what is new: "off" and "denied" can be changed, here or in the
  // system's settings; null where there is nothing to turn on.
  notifications: "on" | "off" | "denied" | null;
};
export type InboxPorts = Clock & {
  // Null on the notes on this device: nobody else is there.
  inbox: Inbox | null;
  context: LiveEntry<InboxContext>;
};
export type InboxScreen = Screen<InboxState, InboxAction, InboxEffect>;

const NONE: InboxNews = { items: [], unread: 0, isLoading: false, error: undefined };

function whatHappened(item: InboxItem, who: string): string {
  const title = item.title || "Untitled";
  switch (item.kind) {
    case "comment":
      return `${who} commented on ${title}`;
    case "reply":
      return `${who} replied on ${title}`;
    // By whom is only a guess: whoever changed the row last.
    case "assigned":
      return `You are ${item.property} on ${title}`;
  }
}

const OFFERS = {
  off: {
    text: "Get a notification when someone replies to you or comments on your pages.",
    button: "Turn on notifications",
  },
  denied: {
    text: "Notifications are turned off for Lydie in Settings.",
    button: "Open Settings",
  },
};

export function inboxScreen(ports: InboxPorts): InboxScreen {
  const { inbox, context } = ports;
  return createScreen<InboxState, InboxAction, InboxEffect>(({ send, changed }) => {
    const now = () => inbox?.get() ?? NONE;
    const offered = () => {
      const { notifications } = context.getSnapshot();
      return inbox && (notifications === "off" || notifications === "denied")
        ? notifications
        : null;
    };
    return {
      state() {
        const { items, unread, isLoading, error } = now();
        const { me, names } = context.getSnapshot();
        const phase =
          items.length > 0 ? "ready" : isLoading ? "loading" : error ? "failed" : "empty";
        const offer = offered();
        return {
          phase,
          message:
            phase === "failed"
              ? `Your inbox could not be read. ${error?.message}`
              : phase !== "empty"
                ? null
                : inbox
                  ? "Replies to you, comments on your pages and what you are assigned to show here."
                  : "The notes on this device have no comments.",
          canReadAll: unread > 0,
          offer: offer && OFFERS[offer],
          items: items.map((item) => ({
            id: item.id,
            title: whatHappened(item, authorName(item.by, names, me)),
            text: (item.kind !== "assigned" && item.text.replace(/\s+/g, " ").trim()) || null,
            when: ago(item.at, ports),
            read: item.isRead,
          })),
        };
      },
      dispatch(action) {
        if (action.type === "readAll") {
          if (now().unread > 0) inbox?.markAllRead();
          return;
        }
        if (action.type === "pressOffer") {
          const offer = offered();
          const failed = "Notifications could not be turned on";
          if (offer)
            send({ type: offer === "off" ? "turnOnNotifications" : "openSettings", failed });
          return;
        }
        const item = now().items.find((each) => each.id === action.item);
        if (!item) return;
        const page = item.documentId;
        if (action.type === "pressItem") {
          send({ type: "preparePage", page });
          return;
        }
        inbox?.markRead(item.id);
        send({ type: "openPage", page, thread: item.kind === "assigned" ? null : item.threadId });
      },
      connect() {
        const offs = [inbox?.subscribe(changed), context.subscribe(changed)];
        return () => {
          for (const off of offs) off?.();
        };
      },
    };
  });
}
