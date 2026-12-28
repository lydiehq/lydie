// The popup, the settings page and the offscreen page; not a script in a web page, which can
// message the worker too.
export function fromOwnPage(
  sender: { id?: string | undefined; url?: string | undefined },
  own: { id: string; origin: string },
): boolean {
  return sender.id === own.id && !!sender.url?.startsWith(own.origin);
}
