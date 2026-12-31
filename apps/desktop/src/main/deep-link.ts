// What a `lydie://` link asks of the app's page (Electron-free, unit-tested). Any website can open
// one, so a link only ever shows something: the person still says yes there.
import { DEEP_LINK_SCHEME } from "../shared/bootstrap.ts";

const TEMPLATE = /^\/([a-z0-9][a-z0-9-]{0,63})\/?$/;

// The command to run, or null for a link that asks for nothing this version knows.
export function commandOf(link: string): string | null {
  const url = URL.parse(link);
  if (url?.protocol !== `${DEEP_LINK_SCHEME}:`) return null;
  // `lydie://template/<slug>`: the dialog that adds it (the templates plugin's commands).
  const slug = url.host === "template" ? TEMPLATE.exec(url.pathname)?.[1] : undefined;
  return slug ? `templates.add.${slug}` : null;
}
