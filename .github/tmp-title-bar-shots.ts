// TEMPORARY (removed before merge): screenshots of the desktop window's title bar on Windows and
// Linux, for .github/workflows/tmp-title-bar-shots.yml. The window buttons are drawn by the
// system, outside the page, so the shots are of the screen, cropped to the window.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { _electron as electron } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "title-bar-shots");
mkdirSync(out, { recursive: true });
const electronBinary = createRequire(join(root, "apps/desktop/package.json"))("electron") as string;
const mainScript = join(root, "apps/desktop/out/main/index.js");
const webDist = join(root, "apps/web/.e2e/desktop");

const base = await mkdtemp(join(tmpdir(), "lydie-shots-"));
const folder = join(base, "Notes");
await mkdir(join(folder, "Projects"), { recursive: true });
await writeFile(join(folder, "Welcome.md"), "# Welcome\n\nA note to look at.\n");
await writeFile(join(folder, "Ideas.md"), "# Ideas\n\n- one\n- two\n");
await writeFile(join(folder, "Projects", "Plan.md"), "# Plan\n\nShip it.\n");

const env: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
env.LYDIE_USER_DATA = join(base, "user-data");
env.LYDIE_WEB_DIST = webDist;
delete env.LYDIE_BACKGROUND;
delete env.ELECTRON_RUN_AS_NODE;

const args = [
  ...(process.platform === "linux" ? ["--no-sandbox"] : []),
  mainScript,
  `--open-folder=${folder}`,
];
const app = await electron.launch({ executablePath: electronBinary, args, env });
const page = await app.firstWindow();
await page.getByTestId("app-shell").waitFor({ timeout: 60_000 });
await page.getByRole("tree", { name: "Documents" }).getByText("Welcome").first().click();
const log: Record<string, unknown> = {};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function prepare(maximized: boolean) {
  await app.evaluate(({ BrowserWindow }, max) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setAlwaysOnTop(true);
    if (max) win.maximize();
    else {
      if (win.isMaximized()) win.unmaximize();
      win.setBounds({ x: 20, y: 20, width: 980, height: 640 });
    }
    win.show();
    win.focus();
  }, maximized);
  await sleep(1500);
}

async function shot(name: string) {
  const bounds = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    return win.getBounds();
  });
  log[name] = {
    bounds,
    state: await page.evaluate(() => (window as any).lydiePlatform.windows.state()),
    wco: await page.evaluate(() => {
      const o = (navigator as any).windowControlsOverlay;
      if (!o) return null;
      const r = o.getTitlebarAreaRect();
      return { visible: o.visible, x: r.x, y: r.y, width: r.width, height: r.height };
    }),
    innerWidth: await page.evaluate(() => window.innerWidth),
    dark: await page.evaluate(() => document.documentElement.classList.contains("dark")),
    os: await page.evaluate(() => document.documentElement.dataset.os ?? null),
  };
  await page.screenshot({ path: join(out, `${process.platform}-${name}-page.png`) });
  const file = join(out, `${process.platform}-${name}.png`);
  const x = Math.max(0, bounds.x);
  const y = Math.max(0, bounds.y);
  if (process.platform === "win32") {
    const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;
$bmp = New-Object System.Drawing.Bitmap ${bounds.width}, ${bounds.height};
$g = [System.Drawing.Graphics]::FromImage($bmp);
$g.CopyFromScreen(${x}, ${y}, 0, 0, $bmp.Size);
$bmp.Save('${file}', [System.Drawing.Imaging.ImageFormat]::Png)`;
    const r = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8" });
    if (r.status !== 0) console.error(r.stderr);
    // The whole screen too, in case the bounds are off.
    const full = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height;
$g = [System.Drawing.Graphics]::FromImage($bmp);
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size);
$bmp.Save('${join(out, `${process.platform}-${name}-screen.png`)}', [System.Drawing.Imaging.ImageFormat]::Png)`;
    spawnSync("powershell", ["-NoProfile", "-Command", full], { encoding: "utf8" });
  } else {
    const r = spawnSync(
      "import",
      ["-window", "root", "-crop", `${bounds.width}x${bounds.height}+${x}+${y}`, "+repage", file],
      { encoding: "utf8" },
    );
    if (r.status !== 0) console.error(r.stderr);
    spawnSync("import", ["-window", "root", join(out, `${process.platform}-${name}-screen.png`)]);
  }
  console.log(name, JSON.stringify(log[name]));
}

async function theme(value: "light" | "dark") {
  await page.evaluate((v) => {
    localStorage.setItem("lydie:plugin:settings:appearance.theme", JSON.stringify(v));
  }, value);
  await page.reload();
  await page.getByTestId("app-shell").waitFor({ timeout: 60_000 });
  await sleep(1000);
}

try {
  await theme("light");
  await prepare(false);
  await shot("light");
  await prepare(true);
  await shot("light-maximized");
  await theme("dark");
  await prepare(false);
  await shot("dark");
  await prepare(true);
  await shot("dark-maximized");
  await prepare(false);
  await page.getByRole("button", { name: "Show right panel" }).click();
  await sleep(800);
  await shot("dark-panel");
  await page.getByRole("button", { name: "Hide right panel" }).click();
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await theme("light");
  await prepare(false);
  await shot("light-sidebar-collapsed");
} finally {
  writeFileSync(join(out, `${process.platform}-log.json`), JSON.stringify(log, null, 2));
  await app.close();
}
