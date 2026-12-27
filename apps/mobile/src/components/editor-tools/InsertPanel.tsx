import { useEffect, useState } from "react";

import { insertSections } from "@/core/insert-menu";
import type { PhotoSource } from "@/core/photos";
import { hasClipboardImage, photoSources } from "@/core/photos-native";
import type { SlashItem } from "@/editor/typeahead";

import { blockSymbol, PHOTO_ROWS } from "./symbols";
import { Tiles } from "./Tiles";
import { ToolsPanel } from "./ToolsPanel";

type Props = {
  // Without it the workspace takes no photos from here.
  onPhoto?: (source: PhotoSource) => void;
  onPick: (item: SlashItem) => void;
  onClose: () => void;
};

const SECTIONS = insertSections();

// The web's `/` list, behind the "+" over the keyboard.
export function InsertPanel({ onPhoto, onPick, onClose }: Props) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    hasClipboardImage().then(
      (has) => {
        if (live) setCopied(has);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);
  const sources = onPhoto ? [...photoSources(), ...(copied ? (["clipboard"] as const) : [])] : [];
  return (
    <ToolsPanel label="Insert" onClose={onClose}>
      {onPhoto && sources.length > 0 ? (
        <Tiles
          title="Media"
          tiles={sources.map((source) => ({
            id: source,
            ...PHOTO_ROWS[source],
            onPress: () => onPhoto(source),
          }))}
        />
      ) : null}
      {SECTIONS.map(({ title, items }) => (
        <Tiles
          key={title}
          title={title}
          tiles={items.map((item) => ({
            id: item.id,
            label: item.title,
            icon: blockSymbol(item.id),
            onPress: () => onPick(item),
          }))}
        />
      ))}
    </ToolsPanel>
  );
}
