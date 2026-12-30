import { describe, expect, it, mock } from "bun:test";

import type { MenuItemConstructorOptions } from "electron";

mock.module("electron", () => ({ app: {}, Menu: {} }));
const { defaultMenu } = await import("./menus.ts");

function viewMenu(runInFocused: (id: string) => void = () => {}) {
  const menu = defaultMenu({
    openFolder: () => {},
    newWindow: () => {},
    quickCapture: () => {},
    runCommand: () => {},
    runInFocused,
  });
  const view = menu.find((item) => item.label === "View");
  return view!.submenu as MenuItemConstructorOptions[];
}

describe("defaultMenu's View menu", () => {
  it("sends the text size commands to the focused window on Mod+=, Mod+- and Mod+0", () => {
    const sent: string[] = [];
    const items = viewMenu((id) => sent.push(id));
    const byAccelerator = (accelerator: string) =>
      items.find((item) => item.accelerator === accelerator);
    for (const accelerator of ["CmdOrCtrl+=", "CmdOrCtrl+Plus", "CmdOrCtrl+-", "CmdOrCtrl+0"]) {
      const item = byAccelerator(accelerator);
      expect(item).toBeDefined();
      expect(item!.role).toBeUndefined();
      (item!.click as () => void)();
    }
    expect(sent).toEqual([
      "settings.textBigger",
      "settings.textBigger",
      "settings.textSmaller",
      "settings.textReset",
    ]);
    expect(byAccelerator("CmdOrCtrl+Plus")?.visible).toBe(false);
  });

  it("zooms the window on Mod+Alt, and resets it without taking Mod+0 or Mod+Alt+0", () => {
    const items = viewMenu();
    const zoom = items
      .filter((item) => item.role === "zoomIn" || item.role === "zoomOut")
      .map((item) => [item.role, item.accelerator]);
    expect(zoom).toEqual([
      ["zoomIn", "CmdOrCtrl+Alt+="],
      ["zoomIn", "CmdOrCtrl+Alt+Plus"],
      ["zoomOut", "CmdOrCtrl+Alt+-"],
    ]);
    expect(items.some((item) => item.role === "resetZoom")).toBe(false);
    const actual = items.find((item) => item.label === "Actual Size");
    expect(actual).toBeDefined();
    expect(actual!.accelerator).toBeUndefined();
    let level: number | undefined;
    const win = { webContents: { setZoomLevel: (next: number) => (level = next) } };
    (actual!.click as (item: unknown, win: unknown) => void)({}, win);
    expect(level).toBe(0);
  });
});
