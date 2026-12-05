// Chats kept small in the window's corner (as Linear does), over whatever the tabs show. Which
// ones, and which of them is open, is a device setting per workspace.
export type Docked = { id: string; open: boolean };

export const dockKey = (workspaceId: string) => `dock:${workspaceId}`;

// At most this many are kept; an older one makes room.
export const MAX_DOCKED = 4;

// Adds a chat, open, with the others closed to their bars (one is read at a time).
export function dock(docked: readonly Docked[], chatId: string): Docked[] {
  const others = docked.filter((d) => d.id !== chatId).map((d) => ({ ...d, open: false }));
  return [...others.slice(-(MAX_DOCKED - 1)), { id: chatId, open: true }];
}

export function undock(docked: readonly Docked[], chatId: string): Docked[] {
  return docked.filter((d) => d.id !== chatId);
}

// Opens a chat's bar into the chat, or closes the open one to its bar.
export function toggle(docked: readonly Docked[], chatId: string): Docked[] {
  const wasOpen = docked.find((d) => d.id === chatId)?.open ?? false;
  return docked.map((d) => ({ ...d, open: d.id === chatId ? !wasOpen : false }));
}

// The docked chats that still exist.
export function existing(docked: readonly Docked[], ids: ReadonlySet<string>): Docked[] {
  return docked.filter((d) => ids.has(d.id));
}

// The open one's size, on this device: dragged by its top edge, its left edge or the corner
// between them (it is anchored to the window's bottom right).
export const SIZE_KEY = "dock-size";
export type Size = { width: number; height: number };
export const DEFAULT_SIZE: Size = { width: 376, height: 544 };
const MIN_SIZE: Size = { width: 320, height: 320 };

export function resized(
  from: Size,
  edge: "top" | "left" | "corner",
  dx: number,
  dy: number,
  room: Size,
): Size {
  const clamp = (value: number, min: number, max: number) =>
    Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
  return {
    // Dragging left or up makes it bigger.
    width: edge === "top" ? from.width : clamp(from.width - dx, MIN_SIZE.width, room.width),
    height: edge === "left" ? from.height : clamp(from.height - dy, MIN_SIZE.height, room.height),
  };
}
