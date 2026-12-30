import { isAccelerator } from "@lydie/platform";
import type {
  AppLockState,
  DownloadProgress,
  DownloadResult,
  FolderRef,
  KeepRunningState,
  NetResponse,
  RecentFolder,
  ScreenCaptureState,
  SendResult,
  SendTarget,
  TrackpadScroll,
  UpdateState,
  WindowState,
} from "@lydie/platform";
// The one IPC contract between the main process and the preload. Each invoke channel has a zod
// schema for its input (the main process parses every payload with it) and a phantom output type.
// The preload imports this file with `import type` only, so zod stays out of the sandboxed bundle.
import { z } from "zod";

type Channel<I extends z.ZodType, O> = { input: I; output: O };

function channel<O = void>() {
  return <I extends z.ZodType>(input: I): Channel<I, O> => ({ input, output: undefined as O });
}

const none = z.object({}).strict();
// Typed arrays survive structured clone as Uint8Array.
const bytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array, "Expected bytes");
const MAX_TEXT = 256 * 1024 * 1024;

const sendParts = z
  .array(z.enum(["json", "pdf", "markdown"]))
  .min(1)
  .max(3);

const fileFilter = z
  .object({
    name: z.string().max(200),
    extensions: z.array(z.string().regex(/^(\*|[a-zA-Z0-9]{1,16})$/)).max(50),
  })
  .strict();

const folderRef = z
  .object({
    id: z.string().max(4096),
    name: z.string().max(1024),
    path: z.string().max(4096).optional(),
  })
  .strict();

export const scopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("local"), folder: folderRef }).strict(),
  z
    .object({
      kind: z.literal("hosted"),
      serverUrl: z.url({ protocol: /^https?$/ }),
      accountId: z.string().min(1).max(200),
    })
    .strict(),
]);

const accelerator = z.string().max(100).refine(isAccelerator, "Not a shortcut");

// A route object the app defines (a tab route); bounded so it fits a renderer argument.
const MAX_ROUTE = 16 * 1024;
const windowRoute = z
  .record(z.string().max(200), z.json())
  .refine((route) => JSON.stringify(route).length <= MAX_ROUTE, "Route too large");

const secretKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.:@-]+$/);

const serviceName = z
  .string()
  .max(100)
  .regex(/^[a-z][a-z0-9-]*$/);
const memberName = z
  .string()
  .max(100)
  .regex(/^[a-zA-Z][\w-]*$/);
const subscriptionId = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[\w-]+$/);

export const invokeContract = {
  "folders:pick": channel<FolderRef | null>()(
    z.object({ title: z.string().max(200).optional() }).strict(),
  ),
  "folders:recent": channel<RecentFolder[]>()(none),
  "folders:forget": channel()(z.object({ id: z.string().max(4096) }).strict()),

  "dialogs:save-file": channel<boolean>()(
    z
      .object({
        defaultName: z.string().max(255),
        content: z.union([z.string().max(MAX_TEXT), bytes]),
        filters: z.array(fileFilter).max(20).optional(),
      })
      .strict(),
  ),

  // A hosted export or backup link, saved where the person picks (main/downloads.ts). `id`
  // names its `downloads:progress` events.
  "downloads:save": channel<DownloadResult>()(
    z
      .object({
        id: subscriptionId,
        url: z.string().max(8192),
        filename: z.string().min(1).max(255),
      })
      .strict(),
  ),

  "window:close": channel()(none),
  // From a panel window only (`platform.panel`).
  "panel:open-in-app": channel()(z.object({ path: z.string().min(1).max(2000) }).strict()),
  "panel:copied": channel<string | null>()(none),
  "panel:set-height": channel()(z.object({ height: z.number().int().min(40).max(1000) }).strict()),
  "window:set-title": channel()(z.object({ title: z.string().max(500) }).strict()),
  "window:open": channel()(
    z
      .object({
        scope: scopeSchema,
        replace: z.boolean().optional(),
        route: windowRoute.optional(),
      })
      .strict(),
  ),

  // The page attached its first menu-action listener: actions queued until then.
  "menu:take-pending": channel<string[]>()(none),
  "shell:open-external": channel()(z.object({ url: z.string().max(8192) }).strict()),
  // platform.net (main/net-get.ts): an https GET outside the page's CORS rules, for feeds.
  "net:get-text": channel<NetResponse>()(z.object({ url: z.string().max(8192) }).strict()),
  // platform.pdf (main/pdf.ts): a PDF of an HTML document the page made, for a page's export.
  "pdf:from-html": channel<Uint8Array>()(
    z
      .object({
        html: z.string().max(MAX_TEXT),
        options: z
          .object({
            paper: z.enum(["a4", "letter"]),
            landscape: z.boolean().optional(),
            margin: z.number().min(0).max(60).optional(),
            pageNumbers: z.boolean().optional(),
          })
          .strict(),
      })
      .strict(),
  ),
  // platform.sendTo (main/send-to.ts): pages handed to shortcuts and programs on this computer.
  "send-to:targets": channel<SendTarget[]>()(none),
  "send-to:add": channel<SendTarget | null>()(
    z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("shortcut"),
          name: z.string().min(1).max(200),
          shortcut: z.string().min(1).max(200),
          parts: sendParts,
        })
        .strict(),
      z
        .object({
          kind: z.literal("command"),
          name: z.string().min(1).max(200),
          args: z.array(z.string().max(1000)).max(50),
          parts: sendParts,
        })
        .strict(),
    ]),
  ),
  "send-to:remove": channel()(z.object({ id: z.string().max(100) }).strict()),
  "send-to:run": channel<SendResult>()(
    z
      .object({
        id: z.string().max(100),
        files: z
          .array(
            z
              .object({
                part: z.enum(["json", "pdf", "markdown"]),
                name: z.string().min(1).max(255),
                content: z.union([z.string().max(MAX_TEXT), bytes]),
              })
              .strict(),
          )
          .max(3),
      })
      .strict(),
  ),
  "app:set-color-scheme": channel()(
    z.object({ scheme: z.enum(["light", "dark", "system"]) }).strict(),
  ),

  "secrets:get": channel<string | null>()(z.object({ key: secretKey }).strict()),
  "secrets:set": channel()(z.object({ key: secretKey, value: z.string().max(64 * 1024) }).strict()),
  "secrets:delete": channel()(z.object({ key: secretKey }).strict()),

  "updater:check": channel()(none),
  "updater:download": channel()(none),
  "updater:restart": channel()(none),

  "shortcuts:quick-capture": channel<string | null>()(none),
  "shortcuts:set-quick-capture": channel<boolean>()(
    z.object({ accelerator: accelerator.nullable() }).strict(),
  ),

  // Privacy mode (LYD-382): keep every window out of screenshots and screen sharing.
  "privacy:screen-capture": channel<ScreenCaptureState>()(none),
  "privacy:set-screen-capture": channel()(z.object({ blocked: z.boolean() }).strict()),

  // Staying in the tray without windows (main/keep-running.ts; Windows and Linux).
  "app:keep-running": channel<KeepRunningState>()(none),
  "app:set-keep-running": channel<boolean>()(z.object({ enabled: z.boolean() }).strict()),

  // The app lock (LYD-383, main/app-lock.ts).
  "app-lock:state": channel<AppLockState>()(none),
  "app-lock:set-up": channel()(
    z
      .object({
        secret: z.string().max(256),
        idleMinutes: z.number().int().min(1).max(1440).nullable(),
        touchId: z.boolean(),
      })
      .strict(),
  ),
  "app-lock:update": channel()(
    z
      .object({
        idleMinutes: z.number().int().min(1).max(1440).nullable().optional(),
        touchId: z.boolean().optional(),
      })
      .strict(),
  ),
  "app-lock:change-secret": channel<boolean>()(
    z.object({ current: z.string().max(256), secret: z.string().max(256) }).strict(),
  ),
  "app-lock:remove": channel<boolean>()(z.object({ current: z.string().max(256) }).strict()),
  "app-lock:lock": channel()(none),
  "app-lock:unlock": channel<boolean>()(z.object({ secret: z.string().max(256) }).strict()),
  "app-lock:unlock-touch-id": channel<boolean>()(none),

  "services:request": channel<unknown>()(
    z.object({ service: serviceName, method: memberName, input: z.unknown() }).strict(),
  ),
  "services:subscribe": channel()(
    z
      .object({ id: subscriptionId, service: serviceName, stream: memberName, params: z.unknown() })
      .strict(),
  ),
  "services:unsubscribe": channel()(z.object({ id: subscriptionId }).strict()),
} as const;

export type InvokeContract = typeof invokeContract;
export type InvokeChannel = keyof InvokeContract;
export type InvokeInput<C extends InvokeChannel> = z.input<InvokeContract[C]["input"]>;
export type InvokeOutput<C extends InvokeChannel> = InvokeContract[C]["output"];

export type ServiceEvent = { id: string; event: unknown } | { id: string; error: string };

// Main → renderer messages. Not validated in the renderer: the main process is trusted.
export type EventContract = {
  "window:state": WindowState;
  "menu:action": string;
  "updater:state": UpdateState;
  "app-lock:state": AppLockState;
  "services:event": ServiceEvent;
  // A trackpad scroll event with its phases (main/trackpad.ts), for two-finger swipes.
  "trackpad:scroll": TrackpadScroll;
  // How far a `downloads:save` has got.
  "downloads:progress": DownloadProgress & { id: string };
};

export type EventChannel = keyof EventContract;
