// Small JSON state in userData: recent folders, the last workspace and window bounds. Written
// atomically and debounced.
import { readFileSync } from "node:fs";

import type { RecentFolder, SendTarget } from "@lydie/platform";
import { z } from "zod";

import { fileWriter } from "./file-writer.ts";
import type { FileWriter } from "./file-writer.ts";

const boundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().min(200),
  height: z.number().min(200),
  maximized: z.boolean().optional(),
});

const stateSchema = z.object({
  recentFolders: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        path: z.string().optional(),
        openedAt: z.number(),
      }),
    )
    .catch([]),
  // The workspace of the app window focused last, reopened on launch. "synced": the remembered
  // hosted workspace (account.json) decides.
  lastWorkspace: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("folder"), id: z.string() }),
      z.object({ kind: z.literal("synced") }),
    ])
    .optional()
    .catch(undefined),
  // Keyed by scope key (see `scopeKey`), so each folder reopens where it was.
  windowBounds: z.record(z.string(), boundsSchema).catch({}),
  // The quick-capture shortcut the user chose; null turns it off, absent means the default.
  quickCapture: z.string().max(100).nullable().optional().catch(undefined),
  // Privacy mode (LYD-382): windows are left out of screenshots, recordings and screen sharing.
  blockScreenCapture: z.boolean().catch(false),
  // Windows and Linux: stay in the tray when the last window closes (keep-running.ts).
  keepRunning: z.boolean().catch(false),
  // Where pages can be sent on this computer (send-to.ts): each agreed to in a system dialog.
  sendTargets: z
    .array(
      z.object({
        id: z.string().max(100),
        name: z.string().max(200),
        kind: z.enum(["shortcut", "command"]),
        target: z.string().max(4096),
        args: z.array(z.string().max(1000)).max(50),
        parts: z.array(z.enum(["json", "pdf", "markdown"])).max(3),
      }),
    )
    .max(50)
    .optional()
    .catch(undefined),
});

export type WindowBounds = z.infer<typeof boundsSchema>;
export type AppState = z.infer<typeof stateSchema>;
export type LastWorkspace = NonNullable<AppState["lastWorkspace"]>;

const MAX_RECENT = 20;
const MAX_BOUNDS = 50;

export class StateStore {
  private state: AppState;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly writer: FileWriter;

  constructor(file: string) {
    this.writer = fileWriter(file);
    let raw: unknown = {};
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // First run or unreadable: start fresh.
    }
    const parsed = stateSchema.safeParse(raw);
    this.state = parsed.success
      ? parsed.data
      : { recentFolders: [], windowBounds: {}, blockScreenCapture: false, keepRunning: false };
  }

  recentFolders(): RecentFolder[] {
    return this.state.recentFolders;
  }

  addRecent(folder: { id: string; name: string; path?: string }) {
    const rest = this.state.recentFolders.filter((entry) => entry.id !== folder.id);
    this.state.recentFolders = [{ ...folder, openedAt: Date.now() }, ...rest].slice(0, MAX_RECENT);
    this.save();
  }

  forgetRecent(id: string) {
    this.state.recentFolders = this.state.recentFolders.filter((entry) => entry.id !== id);
    const last = this.state.lastWorkspace;
    if (last?.kind === "folder" && last.id === id) this.state.lastWorkspace = undefined;
    this.save();
  }

  lastWorkspace(): LastWorkspace | undefined {
    return this.state.lastWorkspace;
  }

  setLastWorkspace(workspace: LastWorkspace) {
    // Called on every focus: write only when it changes.
    if (JSON.stringify(this.state.lastWorkspace) === JSON.stringify(workspace)) return;
    this.state.lastWorkspace = workspace;
    this.save();
  }

  // The folder a plain launch reopens, or null to let the hosted preference decide. Before
  // `lastWorkspace` existed, the newest recent folder stands in unless a synced workspace is preferred.
  folderToRestore(prefersSynced: boolean): string | null {
    const last = this.state.lastWorkspace;
    if (last?.kind === "synced") return null;
    if (last) return this.state.recentFolders.some((f) => f.id === last.id) ? last.id : null;
    return prefersSynced ? null : (this.state.recentFolders[0]?.id ?? null);
  }

  bounds(key: string): WindowBounds | undefined {
    return this.state.windowBounds[key] ?? this.state.windowBounds["*"];
  }

  setBounds(key: string, bounds: WindowBounds) {
    const { [key]: _, ...rest } = this.state.windowBounds;
    const entries = Object.entries(rest).slice(-(MAX_BOUNDS - 2));
    // "*" is the last bounds of any window, used for scopes never opened before.
    this.state.windowBounds = { ...Object.fromEntries(entries), [key]: bounds, "*": bounds };
    this.save();
  }

  quickCaptureShortcut(): string | null | undefined {
    return this.state.quickCapture;
  }

  setQuickCaptureShortcut(accelerator: string | null) {
    this.state.quickCapture = accelerator;
    this.save();
  }

  blockScreenCapture(): boolean {
    return this.state.blockScreenCapture;
  }

  setBlockScreenCapture(blocked: boolean) {
    this.state.blockScreenCapture = blocked;
    this.save();
  }

  sendTargets(): SendTarget[] {
    return this.state.sendTargets ?? [];
  }

  setSendTargets(targets: SendTarget[]) {
    this.state.sendTargets = targets.map((t) => ({ ...t, args: [...t.args], parts: [...t.parts] }));
    this.save();
  }

  keepRunning(): boolean {
    return this.state.keepRunning;
  }

  setKeepRunning(enabled: boolean) {
    this.state.keepRunning = enabled;
    this.save();
  }

  save() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.flush().catch((error: unknown) => console.warn("[lydie] could not save state", error));
    }, 300);
  }

  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    return this.writer.write(JSON.stringify(this.state, null, 2));
  }
}
