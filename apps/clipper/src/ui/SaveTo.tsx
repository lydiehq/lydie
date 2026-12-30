// The popup's "Save to" picker: every cloud workspace and folder, then what adds more (letting the
// clipper talk to Lydie for its folders, connecting another workspace).
import {
  AddRegular,
  CloudRegular,
  ComputerRegular,
  FolderOpenRegular,
  Link,
  Select,
  SelectItem,
} from "@lydie/ui";
import type { ReactNode } from "react";

import type { Destination } from "../destinations.ts";
import { destinationText, ON_THIS_COMPUTER } from "../destinations.ts";
import type { NativeStatus } from "../native/client.ts";
import type { Destinations } from "./use-destinations.ts";

export const DOWNLOAD = "https://lydie.co/download";

const ALLOW = "allow-folders";
const ADD = "add-workspace";

const ICON = "mr-2 size-4 shrink-0 text-gray-500";

// A line on what saving will do when it is not obvious, or why the folders are missing.
export function folderNote(
  native: NativeStatus | null,
  selected: Destination | null,
): string | null {
  switch (native?.kind) {
    case "ready":
      if (native.folders.length === 0) return "Open a folder in Lydie and it shows up here.";
      return !native.running && selected?.kind === "folder"
        ? "Lydie isn’t open. It starts in the background to save this."
        : null;
    case "no-app":
      return `Lydie wasn’t found ${ON_THIS_COMPUTER}. If you have it, open it once.`;
    case "locked":
      return "Lydie is locked. Unlock it to save to its folders.";
    case "outdated":
      return native.which === "app"
        ? "Update Lydie to save to its folders."
        : "Update this extension to save to Lydie’s folders.";
    case "error":
      return `Lydie’s folders aren’t available: ${native.message}`;
    default:
      return null;
  }
}

type Props = {
  destinations: Destinations;
  onError: (message: string | null) => void;
  children?: ReactNode;
};

export function SaveTo({ destinations, onError, children }: Props) {
  const { list, selected, native } = destinations;
  const note = folderNote(native, selected);
  return (
    <div className="flex flex-col gap-1">
      <Select
        label="Save to"
        size="sm"
        selectedKey={selected?.id ?? null}
        onSelectionChange={(key) => {
          // Both are a click, which the browser's permission prompt and sign-in window need.
          if (key === ALLOW) void destinations.allowFolders();
          else if (key === ADD) void destinations.connect({ another: true }).then(onError);
          else if (key !== null) destinations.select(String(key));
        }}
      >
        {list.map((destination) => (
          <SelectItem
            key={destination.id}
            id={destination.id}
            textValue={destinationText(destination)}
          >
            {destination.kind === "cloud" ? (
              <CloudRegular aria-hidden className={ICON} />
            ) : (
              <FolderOpenRegular aria-hidden className={ICON} />
            )}
            <span className="truncate">{destination.name}</span>
            <span className="ml-auto min-w-0 truncate pl-3 text-xs font-normal text-gray-500">
              {destination.detail}
            </span>
          </SelectItem>
        ))}
        {native?.kind === "no-permission" && (
          <SelectItem id={ALLOW} textValue={`Folders ${ON_THIS_COMPUTER}…`}>
            <ComputerRegular aria-hidden className={ICON} />
            <span className="text-gray-600">Folders {ON_THIS_COMPUTER}…</span>
          </SelectItem>
        )}
        <SelectItem id={ADD} textValue="Add a workspace…">
          <AddRegular aria-hidden className={ICON} />
          <span className="text-gray-600">Add a workspace…</span>
        </SelectItem>
      </Select>
      {children}
      {note && (
        <p className="text-xs text-gray-500">
          {note}
          {native?.kind === "no-app" && (
            <>
              {" "}
              <Link href={DOWNLOAD} target="_blank" variant="secondary">
                Get the Lydie app
              </Link>
            </>
          )}
        </p>
      )}
    </div>
  );
}
