import type { ChangelogEntry } from "../types.ts";

export const updateFromTheSidebar: ChangelogEntry = {
  id: "update-from-the-sidebar",
  date: "2026-12-30",
  title: "See when a new version is ready",
  summary:
    "When the desktop app has downloaded a new version, the question mark at the bottom of the sidebar becomes “Restart to update”. Click it to restart into the new version, or to read what changed first.",
  sections: [
    {
      paragraphs: [
        "To look for a new version yourself, open the command palette and choose “Check for updates”. A downloaded version still installs by itself the next time you quit Lydie.",
      ],
    },
  ],
};
