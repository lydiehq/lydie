// The tray icon on Windows and Linux (when it shows: keep-running.ts). Never created on macOS.
import { Menu, nativeImage, screen, Tray } from "electron";

import trayLargePng from "../../build/tray/tray-large.png?asset";
// `?asset`: electron-vite copies the file into out/main, which the package contains, and gives its path.
// oxlint-disable import/default
import trayIco from "../../build/tray/tray.ico?asset";
import trayPng from "../../build/tray/tray.png?asset";
// oxlint-enable import/default
import type { TrayActions, TrayHandle } from "./keep-running.ts";

// Electron removes the icon when its Tray is garbage collected.
let tray: Tray | null = null;

// Windows takes the size it needs from the .ico (16 px at 100 % to 48 px at 300 %). A Linux panel
// scales the one image it gets: 24 px, or 48 px on a scaled display.
function trayImage() {
  if (process.platform === "win32") return nativeImage.createFromPath(trayIco);
  const scaled = screen.getPrimaryDisplay().scaleFactor > 1;
  return nativeImage.createFromPath(scaled ? trayLargePng : trayPng);
}

export function createTray(actions: TrayActions): TrayHandle {
  const image = trayImage();
  if (image.isEmpty()) throw new Error("The tray icon is missing");
  const created = new Tray(image);
  tray = created;
  created.setToolTip("Lydie");
  // A click on Windows, the activation of the icon on Linux.
  created.on("click", () => actions.open());
  return {
    setMenu: (items) =>
      created.setContextMenu(
        Menu.buildFromTemplate(
          items.map((item) =>
            "type" in item
              ? item
              : {
                  label: item.label,
                  accelerator: item.accelerator,
                  // Shown only: the shortcut is registered by shortcuts.ts.
                  registerAccelerator: false,
                  click: () => actions[item.action](),
                },
          ),
        ),
      ),
    destroy() {
      created.destroy();
      if (tray === created) tray = null;
    },
  };
}
