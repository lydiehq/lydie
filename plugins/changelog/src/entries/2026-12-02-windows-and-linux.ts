import type { ChangelogEntry } from "../types.ts";

export const windowsAndLinux: ChangelogEntry = {
  id: "windows-and-linux",
  date: "2026-12-02",
  title: "Lydie for Windows and Linux",
  summary:
    "The desktop app now runs on Windows and Linux as well as Mac, on Intel and ARM. Open a folder of Markdown files or a cloud workspace, the same way on all three.",
  sections: [
    {
      paragraphs: [
        "On Windows, and with the AppImage on Linux, new versions download in the background and install when you restart. There is also a `.deb` for Debian and Ubuntu.",
        "This is an early version and the Windows installer isn't signed yet, so Windows warns you the first time. The release page says how to get past it.",
      ],
    },
  ],
  links: [
    { label: "Download from the release page", href: "https://github.com/lydiehq/lydie/releases" },
  ],
};
