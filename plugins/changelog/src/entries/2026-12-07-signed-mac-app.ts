import type { ChangelogEntry } from "../types.ts";

export const signedMacApp: ChangelogEntry = {
  id: "signed-mac-app",
  date: "2026-12-07",
  title: "The Mac app is signed and updates itself",
  summary:
    "The Mac app is now signed and notarised by Apple, so it opens without a warning and installs new versions in the background, as the Windows app does.",
  sections: [
    {
      paragraphs: [
        "If you have an earlier alpha, download the new version once by hand. After that it keeps itself up to date. You can also install it with Homebrew: `brew install --cask lydiehq/tap/lydie`.",
      ],
    },
  ],
  links: [
    { label: "Download from the release page", href: "https://github.com/lydiehq/lydie/releases" },
  ],
};
