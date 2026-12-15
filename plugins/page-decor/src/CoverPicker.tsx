// What the cover popover holds, after Notion's: a gallery (colours and gradients, set at once and
// kept open so several can be tried), an image from this computer, and a link to one (these two
// close it).
import {
  COVER_COLORS,
  COVER_GRADIENTS,
  type CoverColor,
  coverFillOf,
  type CoverGradient,
  coverGradient,
  useApp,
} from "@lydie/plugin-api";
import {
  Button,
  PickerTab,
  SwatchGrid,
  TabList,
  TabPanel,
  Tabs,
  TextField,
  WithTooltip,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";
import type { DragEvent, ReactNode } from "react";

import { coverFileProblem, coverLink, isImageLink, pickImage, uploadCover } from "./cover-image.ts";

export type CoverTab = "gallery" | "upload" | "link";

export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const COLOR_CHOICES = (Object.keys(COVER_COLORS) as CoverColor[]).map((name) => ({
  id: name,
  name: sentence(name),
  className: COVER_COLORS[name],
}));

export const GRADIENT_CHOICES = (Object.keys(COVER_GRADIENTS) as CoverGradient[]).map((name) => {
  const id = coverGradient(name);
  return { id, name: sentence(name), style: coverFillOf(id)?.style };
});

export const RAINBOW = "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)";

// `#abc` as `#aabbcc`, the only form a colour input takes.
function longHex(hex: string) {
  return hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex;
}

// Any colour, from the system's picker: a colour input laid over a rainbow tile (the colour itself
// once it is one), so a press on the tile opens it. Kept as a hex (`cover: "#3b82f6"`). Each
// `input` while the picker is open is a preview (the cover follows, nothing is written); the
// colour is written once the picker closes (the input's `change`, which React does not expose: its
// onChange is every `input`). It stands in the last place of the colours' last row, which they leave
// free (one less than a multiple of six).
function CustomColor({
  current,
  onPick,
  onPreview,
}: {
  current: string | null;
  onPick: (hex: string) => void;
  onPreview: (hex: string) => void;
}) {
  const tile = useRef<HTMLSpanElement>(null);
  // On the tile: `change` bubbles, and the tooltip wraps the input.
  useEffect(() => {
    const el = tile.current;
    if (!el) return;
    const changed = (event: Event) => onPick((event.target as HTMLInputElement).value);
    el.addEventListener("change", changed);
    return () => el.removeEventListener("change", changed);
  }, [onPick]);
  const hex = current?.startsWith("#") ? longHex(current) : null;
  return (
    <span
      ref={tile}
      className={`absolute right-0 bottom-0 h-9 w-[calc((100%-5*var(--spacing)*1.5)/6)] rounded-md outline-offset-2 outline-gray-800 ring-1 ring-gray-950/10 ring-inset hover:opacity-85 has-focus-visible:outline-2 has-focus-visible:outline-blue-600 ${hex ? "outline-2" : ""}`}
      style={{ background: hex ?? RAINBOW }}
    >
      <WithTooltip label="Any color">
        <input
          type="color"
          aria-label="Any color"
          defaultValue={hex ?? "#3b82f6"}
          onInput={(event) => onPreview(event.currentTarget.value)}
          className="absolute inset-0 size-full cursor-pointer opacity-0"
        />
      </WithTooltip>
    </span>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-gray-500">{title}</h3>
      {children}
    </section>
  );
}

function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-xs text-red-600">
      {children}
    </p>
  );
}

function Upload({ docId, onDone }: { docId: string; onDone: (cover: string) => void }) {
  const app = useApp();
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const take = (file: File | null | undefined) => {
    if (!file || busy) return;
    const refused = coverFileProblem(file, app.workspace.mode === "synced");
    setProblem(refused);
    if (refused) return;
    setBusy(true);
    uploadCover(app, docId, file).then(
      // Closed meanwhile: the person moved on.
      (cover) => live.current && onDone(cover),
      (error: unknown) => {
        if (!live.current) return;
        setBusy(false);
        setProblem(error instanceof Error ? error.message : String(error));
      },
    );
  };
  return (
    <div
      data-testid="cover-drop"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event: DragEvent) => {
        event.preventDefault();
        setDragging(false);
        take(event.dataTransfer.files[0]);
      }}
      className={`flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center text-sm text-gray-600 ${dragging ? "border-gray-950/30 bg-gray-950/4" : "border-gray-950/15"}`}
    >
      <span>Drop an image here, or</span>
      <Button
        size="sm"
        variant="secondary"
        isPending={busy}
        onPress={() => void pickImage().then(take)}
      >
        Choose image…
      </Button>
      {problem ? (
        <Problem>{problem}</Problem>
      ) : (
        <span className="text-xs text-gray-500">Wider than 1,500 pixels looks best.</span>
      )}
    </div>
  );
}

function LinkToImage({ onDone }: { onDone: (cover: string) => void }) {
  const app = useApp();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const submit = async () => {
    if (busy || !text.trim()) return;
    const url = coverLink(text);
    if (!url) return setProblem("Paste a link that starts with https://");
    setProblem(null);
    setBusy(true);
    const shown = await isImageLink(url, app.backend.attachments);
    // Closed meanwhile: the person moved on.
    if (!live.current) return;
    setBusy(false);
    if (shown) onDone(url);
    else setProblem("No image could be loaded from this link.");
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex gap-2">
        <TextField
          aria-label="Link to an image"
          placeholder="Paste a link to an image"
          size="sm"
          autoFocus
          value={text}
          onChange={(next) => {
            setText(next);
            setProblem(null);
          }}
          className="min-w-0 flex-1"
        />
        <Button type="submit" size="sm" isPending={busy} isDisabled={!text.trim()}>
          Use image
        </Button>
      </div>
      {problem ? (
        <Problem>{problem}</Problem>
      ) : (
        <p className="text-xs text-gray-500">
          The image stays where it is, so it only shows while the link works.
        </p>
      )}
    </form>
  );
}

export function CoverPicker({
  docId,
  cover,
  initialTab,
  onPick,
  onPreview,
  onRemove,
  onClose,
}: {
  docId: string;
  // The cover now, as written; null for none.
  cover: string | null;
  initialTab: CoverTab;
  onPick: (cover: string) => void;
  onPreview: (color: string) => void;
  onRemove?: (() => void) | undefined;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<CoverTab>(initialTab);
  const link = useRef<HTMLDivElement>(null);
  const current = cover && coverFillOf(cover) ? cover.toLowerCase() : null;
  const pickAndClose = (next: string) => {
    onPick(next);
    onClose();
  };
  return (
    <Tabs
      selectedKey={tab}
      onSelectionChange={(key) => setTab(key as CoverTab)}
      // A tab opens with focus in what it holds, so the arrow keys must not open it.
      keyboardActivation="manual"
      className="w-[min(440px,calc(100vw-2rem))] gap-3"
      data-testid="cover-picker"
    >
      <div
        className="flex items-center justify-between gap-2"
        // A press leaves focus on the tab, after the field took it: give it back. On the way down,
        // as the tab keeps the click to itself.
        onClickCapture={() => link.current?.querySelector("input")?.focus()}
      >
        <TabList aria-label="Kind of cover" className="gap-0.5">
          <PickerTab id="gallery">Gallery</PickerTab>
          <PickerTab id="upload">Upload</PickerTab>
          <PickerTab id="link">Link</PickerTab>
        </TabList>
        {onRemove && (
          <Button size="xs" variant="ghost" onPress={onRemove}>
            Remove
          </Button>
        )}
      </div>
      <TabPanel id="gallery" className="flex flex-col gap-3 p-1 pt-0">
        <Section title="Colors">
          <div className="relative">
            <SwatchGrid
              aria-label="Colors"
              items={COLOR_CHOICES}
              columns={6}
              value={COLOR_CHOICES.some((c) => c.id === current) ? current : null}
              onPick={onPick}
              autoFocus
              itemClassName="h-9"
            />
            <CustomColor current={current} onPick={onPick} onPreview={onPreview} />
          </div>
        </Section>
        <Section title="Gradients">
          <SwatchGrid
            aria-label="Gradients"
            items={GRADIENT_CHOICES}
            columns={4}
            value={GRADIENT_CHOICES.some((g) => g.id === current) ? current : null}
            onPick={onPick}
            itemClassName="h-14"
          />
        </Section>
      </TabPanel>
      <TabPanel id="upload" className="p-1 pt-0">
        <Upload docId={docId} onDone={pickAndClose} />
      </TabPanel>
      <TabPanel id="link" className="p-1 pt-0">
        <div ref={link}>
          <LinkToImage onDone={pickAndClose} />
        </div>
      </TabPanel>
    </Tabs>
  );
}
