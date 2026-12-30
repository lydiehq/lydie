import clsx from "clsx";

import { notebookImage, notebookLookFor } from "./notebooks";
import type { NotebookLook } from "./notebooks";

type Props = {
  // Stable for the place (a workspace's name, a teamspace's id), so it keeps its cover.
  seed: string;
  // A look to draw in place of the seed's (the editor's preview), with its emblem's drawing.
  look?: NotebookLook | undefined;
  emblemBody?: string | null | undefined;
  size?: number;
  className?: string | undefined;
};

// A place without a picture of its own: a notebook. One `<img>` of a picture built once per look,
// so a list of them costs React an element each and the browser one drawing per look.
export function NotebookIcon({ seed, look, emblemBody, size = 20, className }: Props) {
  return (
    <img
      src={notebookImage(look ?? notebookLookFor(seed), emblemBody)}
      alt=""
      width={size}
      height={size}
      draggable={false}
      data-notebook-icon
      className={clsx("shrink-0", className)}
      style={{ width: size, height: size }}
    />
  );
}
