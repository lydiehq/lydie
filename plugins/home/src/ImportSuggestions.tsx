// Ways to bring notes in from another app, offered while a workspace is new: under the title of
// its Getting started page (where a new workspace opens) and on the home page. One row per
// importer, which opens that importer in Settings → Import and export. Each row can be dismissed,
// on this device and per workspace; with all of them dismissed the section is gone.
import { useApp, useContributions, useDeviceSetting } from "@lydie/plugin-api";
import type { Contributed } from "@lydie/plugin-api";
import {
  Button,
  CloseRegular,
  FileImportRegular,
  focusRingInsetClass,
  sidebarSectionTitleClass,
} from "@lydie/plugin-api/ui";
import { useId } from "react";

export const dismissedImportsKey = (workspaceId: string) => `importsDismissed:${workspaceId}`;

type Props = {
  // "page": a card under a document's title; "home": a section of the home page.
  variant: "page" | "home";
};

export function ImportSuggestions({ variant }: Props) {
  const app = useApp();
  const [dismissed, setDismissed] = useDeviceSetting<string[]>(
    dismissedImportsKey(app.workspace.workspaceId),
    [],
  );
  const importers = useContributions("importer")
    .filter((importer) => !dismissed.includes(importer.id))
    .toSorted((a, b) => (a.order ?? 100) - (b.order ?? 100));
  const headingId = useId();
  if (importers.length === 0) return null;

  const open = (importer: Contributed<"importer">) =>
    app.overlays.open("settings", { page: "import-export", path: importer.id });
  const dismiss = (importer: Contributed<"importer">) => setDismissed([...dismissed, importer.id]);

  return (
    <section
      aria-labelledby={headingId}
      className={
        variant === "page"
          ? "mt-3 mb-5 flex flex-col gap-1 rounded-xl bg-gray-950/[0.03] p-1.5"
          : "flex flex-col gap-1"
      }
    >
      <h2
        id={headingId}
        className={`px-3 ${variant === "page" ? "pt-1.5 pb-0.5" : ""} ${sidebarSectionTitleClass}`}
      >
        Bring your notes in
      </h2>
      <ul className="flex flex-col">
        {importers.map((importer) => (
          <li
            key={`${importer.pluginId}:${importer.id}`}
            className="group relative flex h-9 items-center rounded-lg text-sm hover:bg-gray-950/3"
          >
            <button
              type="button"
              onClick={() => open(importer)}
              className={`flex h-full w-full min-w-0 items-center gap-2.5 rounded-lg px-3 pr-10 text-left ${focusRingInsetClass}`}
            >
              {/* The source's mark on a tile, drawn as the document icons are; centred on the
                  16 px icon column of the rows around it, so the titles line up. */}
              <span className="-mx-1 flex size-6 shrink-0 items-center justify-center rounded-md bg-paper text-[15px] text-gray-900 shadow-surface">
                {importer.icon ?? <FileImportRegular />}
              </span>
              <span className="shrink-0 font-medium text-gray-900">
                Import from {importer.name}
              </span>
              <span className="truncate text-gray-400">{importer.description}</span>
            </button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Dismiss import from ${importer.name}`}
              tooltip="Dismiss"
              tooltipOptions={{ placement: "top", offset: 8 }}
              onPress={() => dismiss(importer)}
              className="absolute right-2 text-gray-500 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-gray-950/5 hover:text-gray-700 pointer-coarse:opacity-100 pressed:bg-gray-950/8"
            >
              <CloseRegular className="size-3.5" />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
