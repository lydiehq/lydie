import { useApp } from "@lydie/plugin-api";
import { NotebookEditor, SpaceIcon, WithTooltip } from "@lydie/plugin-api/ui";
import { useState } from "react";

import { COLORS, ICON_STYLES, NotebookIcon } from "./icons.tsx";
import type { Avatar, IconStyle } from "./icons.tsx";

const STORAGE_KEY = "workspaceAvatar:icons";
const PICTURE_KEY = "workspaceAvatar:picture";
const SIZES = [64, 40, 28, 20, 16];

export function WorkspaceAvatarsPlayground() {
  const app = useApp();
  const [avatar, setAvatar] = useState<Avatar>(() => ({
    color: "forest",
    ...app.storage.get<Partial<Avatar>>(STORAGE_KEY),
  }));
  const [picture, setPicture] = useState<string | null>(
    () => app.storage.get<string>(PICTURE_KEY) ?? null,
  );
  const update = (patch: Partial<Avatar>) => {
    const next = { ...avatar, ...patch };
    setAvatar(next);
    app.storage.set(STORAGE_KEY, next);
  };

  return (
    <div className="min-h-0 grow overflow-y-auto" data-testid="workspace-avatars-playground">
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-8 px-8 pt-10 pb-20">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-medium text-gray-900">Workspace avatars</h1>
          <p className="max-w-xl text-sm text-gray-500">
            A workspace's picture as a matte notebook cover, sewn round its edge with Lydie's mark
            pressed into the middle: the flat cover the app draws, and versions with some depth that
            show the pages under it.
          </p>
        </header>

        <section
          aria-label="Editor"
          data-testid="notebook-editor"
          className="flex flex-col gap-4 rounded-xl border border-gray-200 bg-surface p-5"
        >
          <NotebookEditor
            seed="Lydie"
            image={picture}
            title="Picture"
            description="The editor in a cloud workspace's settings. Saved here in this browser only."
            onSave={async (image) => {
              setPicture(image);
              app.storage.set(PICTURE_KEY, image);
            }}
          />
          <div className="flex items-center gap-3 border-t border-gray-100 pt-4">
            <span className="text-xs text-gray-500">As saved</span>
            {[40, 28, 20, 16].map((size) => (
              <SpaceIcon key={size} seed="Lydie" image={picture} size={size} />
            ))}
          </div>
        </section>

        <section aria-label="Settings" className="flex flex-wrap items-center gap-x-8 gap-y-3">
          <div className="flex items-center gap-2">
            {COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                aria-label={color.name}
                aria-pressed={color.id === avatar.color}
                title={color.name}
                onClick={() => update({ color: color.id })}
                className="size-6 cursor-pointer rounded-full ring-1 ring-gray-950/15 outline-offset-2 outline-blue-600 ring-inset aria-pressed:outline-2"
                style={{ backgroundColor: color.color }}
              />
            ))}
          </div>
        </section>

        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {ICON_STYLES.map((style) => (
            <Card key={style.id} style={style} avatar={avatar} />
          ))}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-xs font-medium text-gray-500">Every colour</h2>
          <div className="flex flex-col gap-3">
            {ICON_STYLES.map((style) => (
              <div key={style.id} data-icon-row={style.id} className="flex items-center gap-3">
                <span className="w-24 shrink-0 text-xs text-gray-500">{style.name}</span>
                {COLORS.map((color) => (
                  <WithTooltip key={color.id} label={color.name}>
                    <button
                      type="button"
                      aria-label={`${style.name}, ${color.name}`}
                      className="cursor-pointer"
                      onClick={() => update({ color: color.id })}
                    >
                      <NotebookIcon style={style} avatar={{ color: color.id }} size={56} />
                    </button>
                  </WithTooltip>
                ))}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function Card({ style, avatar }: { style: IconStyle; avatar: Avatar }) {
  return (
    <article
      data-icon-style={style.id}
      className="flex flex-col overflow-hidden rounded-xl border border-gray-200 bg-surface"
    >
      <header className="flex flex-col gap-0.5 border-b border-gray-100 px-4 py-2.5">
        <h2 className="text-sm font-medium text-gray-800">{style.name}</h2>
        <p className="text-xs text-gray-500">{style.note}</p>
      </header>
      <div className="flex grow flex-col items-center gap-6 px-4 py-8">
        <div className="drop-shadow-[0_8px_10px_rgb(0_0_0/0.16)]">
          <NotebookIcon style={style} avatar={avatar} size={152} />
        </div>
        <div className="flex items-end gap-2.5">
          {SIZES.map((size) => (
            <NotebookIcon key={size} style={style} avatar={avatar} size={size} />
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 border-t border-gray-100">
        <Sidebar style={style} avatar={avatar} />
        <div className="dark">
          <Sidebar style={style} avatar={avatar} />
        </div>
      </div>
    </article>
  );
}

function Sidebar({ style, avatar }: { style: IconStyle; avatar: Avatar }) {
  return (
    <div className="flex items-center gap-2 bg-canvas px-3 py-3 text-gray-900">
      <NotebookIcon style={style} avatar={avatar} size={28} />
      <div className="flex min-w-0 flex-col leading-tight">
        <span className="truncate text-sm font-medium">Lydie</span>
        <span className="truncate text-xs text-gray-500">In this browser</span>
      </div>
    </div>
  );
}
