import type { MenuItem } from "@lydie/platform";
import { app, Menu } from "electron";
import type { BrowserWindow, MenuItemConstructorOptions } from "electron";

import { NEW_WINDOW_SWITCH } from "./launch-args.ts";
import type { WindowContext } from "./windows.ts";

const isMac = process.platform === "darwin";

export function toElectronMenu(
  items: MenuItem[],
  onClick: (id: string) => void,
): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if (item.type === "separator") return { type: "separator" };
    const id = item.id;
    return {
      type: item.submenu ? "submenu" : (item.type ?? "normal"),
      label: item.label,
      role: item.role,
      accelerator: item.accelerator,
      enabled: item.enabled,
      checked: item.checked,
      submenu: item.submenu ? toElectronMenu(item.submenu, onClick) : undefined,
      click: id && !item.role ? () => onClick(id) : undefined,
    };
  });
}

type DefaultMenuActions = {
  openFolder: () => void;
  newWindow: () => void;
  openDiagnostics?: () => void;
  // Runs one of the page's commands (the feedback plugin's) in the app window focused last.
  runCommand: (id: string) => void;
  // The same in the app window that has focus; nothing when none does.
  runInFocused: (id: string) => void;
};

// The menu until a page sets its own: standard roles plus the few actions the shell owns.
export function defaultMenu(actions: DefaultMenuActions): MenuItemConstructorOptions[] {
  const file: MenuItemConstructorOptions = {
    label: "File",
    submenu: [
      { label: "New Window", accelerator: "CmdOrCtrl+Shift+N", click: actions.newWindow },
      { label: "Open Folder…", accelerator: "CmdOrCtrl+O", click: actions.openFolder },
      { type: "separator" },
      isMac ? { role: "close" } : { role: "quit" },
    ],
  };
  const developer: MenuItemConstructorOptions[] = actions.openDiagnostics
    ? [
        {
          label: "Developer",
          submenu: [
            { label: "Platform Diagnostics", click: actions.openDiagnostics },
            { role: "toggleDevTools" },
            // Mod+R is the table's "fill right" (as in Notion), so reload is Mod+Shift+R.
            { role: "reload", accelerator: "CmdOrCtrl+Shift+R" },
          ],
        },
      ]
    : [];
  // The standard View menu without Reload (its Mod+R belongs to the page). Mod+=/-/0 change the
  // documents' text size (the settings plugin's commands); zooming the window is on Mod+Alt.
  // "Plus" needs Shift on most layouts, so each "=" has a hidden "Plus" twin.
  const text = (label: string, accelerator: string, id: string): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => actions.runInFocused(id),
  });
  const view: MenuItemConstructorOptions = {
    label: "View",
    submenu: [
      text("Bigger Text", "CmdOrCtrl+=", "settings.textBigger"),
      { ...text("Bigger Text", "CmdOrCtrl+Plus", "settings.textBigger"), visible: false },
      text("Smaller Text", "CmdOrCtrl+-", "settings.textSmaller"),
      text("Default Text Size", "CmdOrCtrl+0", "settings.textReset"),
      { type: "separator" },
      { role: "zoomIn", accelerator: "CmdOrCtrl+Alt+=" },
      { role: "zoomIn", accelerator: "CmdOrCtrl+Alt+Plus", visible: false },
      { role: "zoomOut", accelerator: "CmdOrCtrl+Alt+-" },
      // No shortcut: Mod+Alt+0 is the editor's "Turn into text", and the resetZoom role would
      // take Mod+0 back.
      {
        label: "Actual Size",
        click: (_item, win) => (win as BrowserWindow | undefined)?.webContents.setZoomLevel(0),
      },
      { type: "separator" },
      { role: "togglefullscreen" },
      ...(developer.length ? [] : [{ role: "toggleDevTools" } as const]),
    ],
  };
  // `role: "help"` puts macOS's menu search in it. The ids are the feedback plugin's commands.
  const help: MenuItemConstructorOptions = {
    role: "help",
    submenu: [
      { label: "Report a Bug…", click: () => actions.runCommand("feedback.bug") },
      { label: "Suggest an Idea…", click: () => actions.runCommand("feedback.idea") },
      { label: "Email Feedback…", click: () => actions.runCommand("feedback.email") },
    ],
  };
  return [
    ...(isMac ? [{ role: "appMenu" } as const] : []),
    file,
    { role: "editMenu" },
    view,
    { role: "windowMenu" },
    ...developer,
    help,
  ];
}

export function applyMenu(
  context: WindowContext | undefined,
  fallback: MenuItemConstructorOptions[],
  onAction: (context: WindowContext, id: string) => void,
) {
  const template = context?.menu
    ? toElectronMenu(context.menu, (id) => onAction(context, id))
    : fallback;
  const menu = Menu.buildFromTemplate(template);
  if (isMac) Menu.setApplicationMenu(menu);
  else if (context) {
    context.win.setMenu(menu);
    hideMenuBar(context.win);
  }
}

// Windows and Linux: each window has the menu for its accelerators (zoom, full screen, reload in
// development), but no menu bar: the page draws its own title bar and menus. A hidden bar's
// accelerators still work; Alt does not bring it back (`autoHideMenuBar` off).
export function hideMenuBar(win: BrowserWindow) {
  if (isMac) return;
  win.autoHideMenuBar = false;
  win.setMenuBarVisibility(false);
}

// Shows a context menu and resolves the chosen item's id, or null when dismissed.
export function popupMenu(
  win: BrowserWindow,
  items: MenuItem[],
  position?: { x: number; y: number },
): Promise<string | null> {
  return new Promise((resolve) => {
    let chosen: string | null = null;
    const menu = Menu.buildFromTemplate(
      toElectronMenu(items, (id) => {
        chosen = id;
        resolve(id);
      }),
    );
    menu.popup({
      window: win,
      ...position,
      // On macOS the close callback runs before the click handler; let the click land first.
      callback: () => setTimeout(() => resolve(chosen), 0),
    });
  });
}

// Spelling suggestions and edit actions for editable fields the page did not handle itself
// (a page that calls preventDefault() on `contextmenu` never reaches this).
export function attachEditContextMenu(win: BrowserWindow) {
  win.webContents.on("context-menu", (_event, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const template: MenuItemConstructorOptions[] = [];
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      template.push({
        label: suggestion,
        click: () => win.webContents.replaceMisspelling(suggestion),
      });
    }
    if (params.misspelledWord) {
      template.push(
        {
          label: "Add to Dictionary",
          click: () =>
            win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
        },
        { type: "separator" },
      );
    }
    if (params.isEditable) template.push({ role: "cut" });
    template.push({ role: "copy" });
    if (params.isEditable) template.push({ role: "paste" }, { role: "selectAll" });
    Menu.buildFromTemplate(template).popup({ window: win });
  });
}

// "New Window" on the Dock icon (macOS) and in the taskbar's jump list (Windows). A jump list
// task starts the app again with `--new-window`, which the running instance gets as
// `second-instance`. `appArgs`: what comes before it (the app path of an unpackaged run).
export function setDockMenu(newWindow: () => void, appArgs: readonly string[] = []) {
  if (isMac) {
    app.dock?.setMenu(Menu.buildFromTemplate([{ label: "New Window", click: newWindow }]));
  } else if (process.platform === "win32") {
    app.setUserTasks([
      {
        program: process.execPath,
        arguments: [...appArgs.map((arg) => `"${arg}"`), NEW_WINDOW_SWITCH].join(" "),
        iconPath: process.execPath,
        iconIndex: 0,
        title: "New Window",
        description: "Open a new Lydie window",
      },
    ]);
  }
}
