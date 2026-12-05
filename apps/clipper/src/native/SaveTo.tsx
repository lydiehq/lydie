// The popup's "Save to" picker: the cloud workspace and the folders Lydie knows, with a line on
// what will happen when it is not obvious (Lydie starting, locked, too old). Shows nothing when
// there is only the cloud to pick.
import {
  Button,
  CloudRegular,
  ComputerRegular,
  FolderOpenRegular,
  Select,
  SelectItem,
  SelectSection,
} from "@lydie/ui";

import { CLOUD } from "./destinations.ts";
import type { Destinations } from "./destinations.ts";

// Offered in the list until the browser lets the extension talk to Lydie.
const ALLOW = "allow-folders";

function note(destinations: Destinations): string | null {
  const { status, selected } = destinations;
  if (!status) return null;
  switch (status.kind) {
    case "ready":
      return !status.running && selected !== CLOUD && selected !== null
        ? "Lydie isn’t open. It starts in the background to save this."
        : null;
    case "locked":
      return "Lydie is locked. Unlock it to save to its folders.";
    case "outdated":
      return status.which === "app"
        ? "Update Lydie to save to its folders."
        : "Update this extension to save to Lydie’s folders.";
    case "error":
      return `Lydie’s folders aren’t available: ${status.message}`;
    default:
      return null;
  }
}

export function SaveTo({ destinations }: { destinations: Destinations }) {
  const { status, cloud, folders, selected } = destinations;
  const askPermission = status?.kind === "no-permission";
  const text = note(destinations);
  if (folders.length === 0 && !(askPermission && cloud)) return text ? <Note text={text} /> : null;

  return (
    <div className="flex flex-col gap-1">
      <Select
        label="Save to"
        size="sm"
        selectedKey={selected}
        onSelectionChange={(key) => {
          // Picking it is a click, which the browser's prompt needs.
          if (key === ALLOW) void destinations.allowFolders();
          else if (key !== null) destinations.select(String(key));
        }}
      >
        {cloud && (
          <SelectItem id={CLOUD} textValue="Cloud workspace">
            <CloudRegular aria-hidden className="mr-2 size-4 shrink-0 text-gray-500" />
            Cloud workspace
          </SelectItem>
        )}
        {folders.length > 0 && (
          <SelectSection title="On this computer">
            {folders.map((folder) => (
              <SelectItem key={folder.id} id={folder.id} textValue={folder.name}>
                <FolderOpenRegular aria-hidden className="mr-2 size-4 shrink-0 text-gray-500" />
                <span className="truncate">{folder.name}</span>
                <span className="ml-2 truncate text-xs text-gray-500">{folder.path}</span>
              </SelectItem>
            ))}
          </SelectSection>
        )}
        {askPermission && (
          <SelectItem id={ALLOW} textValue="Folders on this computer…">
            <ComputerRegular aria-hidden className="mr-2 size-4 shrink-0 text-gray-500" />
            Folders on this computer…
          </SelectItem>
        )}
      </Select>
      {text && <Note text={text} />}
    </div>
  );
}

function Note({ text }: { text: string }) {
  return <p className="text-xs text-gray-500">{text}</p>;
}

// For a popup with no cloud connection: lets the browser talk to Lydie, or says what is missing.
export function FoldersAction({ destinations }: { destinations: Destinations }) {
  const { status } = destinations;
  if (status?.kind === "no-permission") {
    return (
      <Button size="sm" variant="secondary" onPress={() => void destinations.allowFolders()}>
        Save to folders on this computer
      </Button>
    );
  }
  const text = note(destinations);
  return text ? <Note text={text} /> : null;
}

// After a save to a folder: opens it in Lydie.
export function ShowInLydie({
  destinations,
  folderId,
}: {
  destinations: Destinations;
  folderId: string;
}) {
  return (
    <Button
      size="sm"
      variant="secondary"
      onPress={() => void destinations.show(folderId).then(() => window.close())}
    >
      Show in Lydie
    </Button>
  );
}
