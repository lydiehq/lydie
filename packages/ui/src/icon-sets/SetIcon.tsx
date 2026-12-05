import clsx from "clsx";
import { useEffect, useSyncExternalStore } from "react";

import { ICON_COLORS, loadSetIcon, setIconBody, subscribeSetIcons } from "./icon-sets";
import type { IconColor, IconSetId } from "./icon-sets";

type Props = {
  set: IconSetId;
  name: string;
  color?: IconColor;
  // In px; without it the icon is as tall as the text (1em).
  size?: number;
  className?: string | undefined;
};

// An icon from a set, in one of the icon colours. Its box is there at once; the drawing fills it
// when its shard has loaded.
export function SetIcon({ set, name, color = "gray", size, className }: Props) {
  const body = useSyncExternalStore(subscribeSetIcons, () => setIconBody(set, name));
  useEffect(() => {
    if (setIconBody(set, name) === undefined) void loadSetIcon(set, name).catch(() => {});
  }, [set, name]);
  return (
    <svg
      viewBox="0 0 24 24"
      width={size ?? "1em"}
      height={size ?? "1em"}
      fill="currentColor"
      aria-hidden
      data-icon-set={set}
      data-icon={name}
      className={clsx("shrink-0", ICON_COLORS[color], className)}
      dangerouslySetInnerHTML={{ __html: body ?? "" }}
    />
  );
}
