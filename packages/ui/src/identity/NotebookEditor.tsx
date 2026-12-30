import { useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "../components/Button";
import { SearchField } from "../components/SearchField";
import { WithTooltip } from "../components/Tooltip";
import {
  loadIconSet,
  loadSetIcon,
  searchSetIcons,
  setIconBody,
  subscribeSetIcons,
} from "../icon-sets/icon-sets";
import type { IconSetIndex, SetIconInfo } from "../icon-sets/icon-sets";
import { SetIcon } from "../icon-sets/SetIcon";
import { LydieMark, SpaceIcon } from "./Avatar";
import { NotebookIcon } from "./Notebook";
import {
  NOTEBOOK_BANDS,
  NOTEBOOK_COVERS,
  notebookImage,
  notebookLookFor,
  parseNotebookImage,
} from "./notebooks";
import type { NotebookLook } from "./notebooks";

const SET = "mingcute";
const SHOWN = 48;

type Props = {
  // Picks the notebook a place without a picture shows (a workspace's name).
  seed: string;
  image: string | null;
  title: string;
  description: string;
  // Saves the picture. On a rejection the editor stays open; the caller says what went wrong.
  onSave: (image: string) => Promise<void>;
  // Shows the picture without the button (no permission to change it).
  readOnly?: boolean;
  size?: number;
};

const swatchClass =
  "size-6 cursor-pointer rounded-full ring-1 ring-gray-950/15 outline-offset-2 outline-gray-800 ring-inset aria-pressed:outline-2";

function emblemName(look: NotebookLook): string | null {
  return look.emblem?.startsWith(`${SET}:`) ? look.emblem.slice(SET.length + 1) : null;
}

// A place's picture as a notebook, with a choice of its cover, its elastic band and what is
// pressed into the cover: Lydie's mark, or an icon. A workspace's picture.
export function NotebookEditor({
  seed,
  image,
  title,
  description,
  onSave,
  readOnly = false,
  size = 96,
}: Props) {
  // null while the picture is only shown.
  const [draft, setDraft] = useState<NotebookLook | null>(null);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const name = draft ? emblemName(draft) : null;
  const body = useSyncExternalStore(subscribeSetIcons, () =>
    name ? setIconBody(SET, name) : null,
  );
  useEffect(() => {
    if (name && setIconBody(SET, name) === undefined) void loadSetIcon(SET, name).catch(() => {});
  }, [name]);

  const close = () => {
    setDraft(null);
    setPicking(false);
  };
  const save = async (look: NotebookLook) => {
    if (saving) return;
    setSaving(true);
    const emblem = emblemName(look);
    // Not `try`: the React Compiler skips a component with a condition inside one.
    const saved = await (emblem ? loadSetIcon(SET, emblem) : Promise.resolve(null))
      .then((drawing) => onSave(notebookImage(look, drawing)))
      .then(
        () => true,
        () => false,
      );
    if (saved) close();
    setSaving(false);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-5">
        {draft ? (
          <NotebookIcon seed={seed} look={draft} emblemBody={body} size={size} />
        ) : (
          <SpaceIcon seed={seed} image={image} size={size} />
        )}
        <div className="flex min-w-0 flex-col gap-3">
          <div>
            <p className="text-sm font-medium text-gray-900">{title}</p>
            <p className="text-sm text-gray-500">
              {draft ? "Pick a cover, a band and what is pressed into the cover." : description}
            </p>
          </div>
          {readOnly ? null : draft ? (
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" isPending={saving} onPress={() => void save(draft)}>
                Save
              </Button>
              {/* Not while saving: a failure then has the picture to stay with. */}
              <Button size="sm" variant="ghost" isDisabled={saving} onPress={close}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                onPress={() => setDraft(parseNotebookImage(image) ?? notebookLookFor(seed))}
              >
                Change notebook
              </Button>
            </div>
          )}
        </div>
      </div>

      {draft && (
        <div className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-xs font-medium text-gray-500">Cover</legend>
            <div className="flex flex-wrap gap-2">
              {NOTEBOOK_COVERS.map((cover) => (
                <WithTooltip key={cover.id} label={cover.name}>
                  <button
                    type="button"
                    aria-label={`${cover.name} cover`}
                    aria-pressed={cover.id === draft.cover}
                    onClick={() => setDraft({ ...draft, cover: cover.id })}
                    className={swatchClass}
                    style={{ backgroundColor: cover.color }}
                  />
                </WithTooltip>
              ))}
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-xs font-medium text-gray-500">Band</legend>
            <div className="flex flex-wrap gap-2">
              {NOTEBOOK_BANDS.map((band) => (
                <WithTooltip key={band.id} label={band.name}>
                  <button
                    type="button"
                    aria-label={`${band.name} band`}
                    aria-pressed={band.id === draft.band}
                    onClick={() => setDraft({ ...draft, band: band.id })}
                    className={swatchClass}
                    style={
                      band.color
                        ? { backgroundColor: band.color }
                        : { backgroundImage: "linear-gradient(135deg, #8a8a8a 50%, #c9c9c9 50%)" }
                    }
                  />
                </WithTooltip>
              ))}
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-xs font-medium text-gray-500">Emblem</legend>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                data-current={draft.emblem === null || undefined}
                onPress={() => {
                  setDraft({ ...draft, emblem: null });
                  setPicking(false);
                }}
              >
                <LydieMark size={14} />
                Lydie
              </Button>
              <Button
                size="sm"
                variant="secondary"
                data-current={draft.emblem !== null || undefined}
                onPress={() => setPicking(!picking)}
              >
                {name && <SetIcon set={SET} name={name} size={14} />}
                Choose an icon
              </Button>
            </div>
            {picking && (
              <EmblemPicker
                value={name}
                onPick={(icon) => setDraft({ ...draft, emblem: `${SET}:${icon}` })}
              />
            )}
          </fieldset>
        </div>
      )}
    </div>
  );
}

function EmblemPicker({ value, onPick }: { value: string | null; onPick: (name: string) => void }) {
  const [index, setIndex] = useState<IconSetIndex | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let current = true;
    void loadIconSet(SET).then(
      (loaded) => {
        if (current) setIndex(loaded);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);
  const icons: SetIconInfo[] = !index
    ? []
    : query.trim()
      ? searchSetIcons(index, query, SHOWN)
      : index.categories.flatMap((category) => category.icons.slice(0, 6)).slice(0, SHOWN);
  return (
    <div className="flex max-w-md flex-col gap-2">
      <SearchField
        aria-label="Search icons"
        placeholder="Search icons"
        size="sm"
        value={query}
        onChange={setQuery}
      />
      <div className="flex flex-wrap gap-0.5">
        {icons.map((icon) => (
          <WithTooltip key={icon.name} label={icon.label}>
            <button
              type="button"
              aria-label={icon.label}
              aria-pressed={icon.name === value}
              onClick={() => onPick(icon.name)}
              className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-gray-700 hover:bg-gray-950/6 aria-pressed:bg-gray-950/10"
            >
              <SetIcon set={SET} name={icon.name} size={18} />
            </button>
          </WithTooltip>
        ))}
        {index && icons.length === 0 && <p className="text-sm text-gray-500">No icons match.</p>}
      </div>
    </div>
  );
}
