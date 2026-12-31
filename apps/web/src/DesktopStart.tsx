// The desktop app's window with neither a folder nor a synced workspace: the two ways Lydie works, a
// folder of Markdown files on this computer and Lydie Cloud.
import { toPlatformError } from "@lydie/platform";
import type { FolderRef, RecentFolder } from "@lydie/platform";
import type { HostedApiError, HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";
import { TWO_FACTOR_REQUIRED } from "@lydie/sync";
import type { AccountWireState, AuthProvider } from "@lydie/sync";
import {
  AppleButton,
  ArrowRightRegular,
  Button,
  CloseRegular,
  CloudWorkspaceIllustration,
  Dialog,
  focusRing,
  FolderOpenRegular,
  FolderWorkspaceIllustration,
  GoogleIcon,
  Heading,
  LydieMark,
  Modal,
  SpaceIcon,
  TextField,
  useAsyncAction,
} from "@lydie/ui";
import { useEffect, useReducer, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Button as AriaButton } from "react-aria-components";

import { authReducer, initialAuth, secondFactorFailure } from "./auth-form.ts";
import { unwrap } from "./desktop.ts";
import type { NoWorkspaceError } from "./desktop.ts";
import { ForgotPasswordForm } from "./ForgotPassword.tsx";
import { SecondFactorForm } from "./SecondFactorForm.tsx";
import { rememberWelcome } from "./welcome.ts";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const MAX_RECENT = 8;

// "/Users/me/Notes" → "~/Notes" (macOS, Linux, Windows home folders).
function displayPath(path: string) {
  return path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=$|[/\\])/, "~");
}

type StartModel = ReturnType<typeof useStart>;

function useStart(start: NoWorkspaceError) {
  const { client, platform } = start;
  const [state, setState] = useState<AccountWireState | null>(null);
  // The cloud workspaces of the account they were listed for: another account, or none, sees none.
  const [cloud, setCloud] = useState<{
    userId: string;
    workspaces: HostedWorkspaceSummary[] | null;
    error: string | null;
  } | null>(null);
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  const [folderError, setFolderError] = useState<string | null>(null);

  useEffect(() => {
    void client.request("state", null).then(setState);
    return client.subscribe("state", null, setState);
  }, [client]);

  useEffect(() => {
    platform.folders
      .recent()
      .then(setFolders)
      .catch(() => {});
  }, [platform]);

  const userId = state?.status === "signed-in" ? state.user.id : null;
  useEffect(() => {
    if (!userId) return;
    let current = true;
    client.request("workspaces", null).then(
      (wire) => {
        if (!current) return;
        try {
          setCloud({ userId, workspaces: unwrap(wire), error: null });
        } catch (e) {
          setCloud({ userId, workspaces: null, error: message(e) });
        }
      },
      (e: unknown) => current && setCloud({ userId, workspaces: null, error: message(e) }),
    );
    return () => {
      current = false;
    };
  }, [client, userId]);
  const listed = cloud && cloud.userId === userId ? cloud : null;

  const openFolder = async (folder: FolderRef) => {
    setFolderError(null);
    try {
      await platform.windows.open({ scope: { kind: "local", folder } });
      platform.windows.close();
    } catch (e) {
      setFolderError(`Could not open ${folder.name}: ${toPlatformError(e).detail}`);
    }
  };

  return {
    start,
    state,
    user: state?.status === "signed-in" ? state.user : null,
    workspaces: listed?.workspaces ?? [],
    folders: folders.slice(0, MAX_RECENT),
    folderError,
    cloudError: listed?.error ?? null,
    openFolder,
    pickFolder: async () => {
      const folder = await platform.folders.pick({ title: "Open a folder of notes" });
      if (folder) await openFolder(folder);
    },
    forgetFolder: async (id: string) => {
      await platform.folders.forget(id);
      setFolders(await platform.folders.recent());
    },
    openCloud: async (workspaceId: string) => {
      await client.request("setScope", { scope: { kind: "hosted", workspaceId } });
      window.location.reload();
    },
    signOut: () => void client.request("signOut", null),
  };
}

const FOLDER_TITLE = "A folder on this computer";
const FOLDER_TEXT = "Your notes as Markdown files you own. No account, and it works offline.";
const CLOUD_TITLE = "Lydie Cloud";
const CLOUD_TEXT = "Your notes on every device, and a place to write with your team.";

export function DesktopStart({ start }: { start: NoWorkspaceError }) {
  const model = useStart(start);
  const [cloudOpen, setCloudOpen] = useState(false);
  const recent = model.folders.length + model.workspaces.length > 0;
  return (
    <div
      className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 pt-20 pb-12"
      data-testid="desktop-start"
    >
      {/* Without the system's title bar (macOS, Windows, Linux), the window moves by its top. */}
      {start.platform.capabilities.customTitleBar && (
        <div
          aria-hidden
          className="fixed inset-x-0 top-0 z-10 [-webkit-app-region:drag]"
          style={{ height: start.platform.windows.state().titleBar.height }}
        />
      )}
      <div className="flex w-full max-w-2xl flex-col gap-8">
        <header className="flex flex-col items-start gap-4">
          <LydieMark size={24} className="text-gray-900" />
          <div className="flex flex-col gap-1">
            <Heading level={1} className="text-xl font-medium text-gray-900">
              Where do your notes live?
            </Heading>
            <p className="text-sm text-gray-600">Pick one to start. You can use both.</p>
          </div>
        </header>
        <div className="grid gap-4 sm:grid-cols-2">
          <Tile
            picture={<FolderWorkspaceIllustration className="h-auto max-h-40 w-[78%]" />}
            title={FOLDER_TITLE}
            text={FOLDER_TEXT}
            action="Open folder…"
            onPress={() => void model.pickFolder()}
          />
          <Tile
            picture={<CloudWorkspaceIllustration className="h-auto max-h-40 w-[86%]" />}
            title={CLOUD_TITLE}
            text={CLOUD_TEXT}
            action={
              model.user ? `Signed in as ${model.user.email}` : "Sign in or create an account"
            }
            onPress={() => setCloudOpen(true)}
          />
        </div>
        {model.folderError && <Alert>{model.folderError}</Alert>}
        {recent && (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-gray-500">Recent</span>
            <ul
              aria-label="Recent"
              className="-mx-2 grid gap-x-4 sm:grid-cols-2"
              data-testid="recent-workspaces"
            >
              <FolderRows model={model} />
              <CloudRows model={model} />
            </ul>
          </div>
        )}
      </div>
      <Modal isOpen={cloudOpen} isDismissable onOpenChange={setCloudOpen} size="sm">
        <Dialog aria-label={CLOUD_TITLE} className="flex flex-col gap-5 p-6">
          <div className="flex flex-col gap-1">
            <Heading slot="title" className="text-base font-medium text-gray-900">
              {model.user ? CLOUD_TITLE : "Sign in to Lydie Cloud"}
            </Heading>
            <p className="text-sm text-gray-600">{CLOUD_TEXT}</p>
          </div>
          {model.user ? <CloudSignedIn model={model} /> : <SignIn model={model} />}
        </Dialog>
      </Modal>
    </div>
  );
}

type TileProps = {
  picture: ReactNode;
  title: string;
  text: string;
  action: string;
  onPress: () => void;
};

function Tile({ picture, title, text, action, onPress }: TileProps) {
  return (
    <AriaButton
      onPress={onPress}
      className={focusRing({
        className:
          "group flex flex-col overflow-hidden rounded-2xl bg-surface text-left shadow-surface ring ring-gray-950/5 transition-[box-shadow,translate] duration-200 hover:-translate-y-0.5 hover:ring-gray-950/10 data-pressed:translate-y-0",
      })}
    >
      <div className="flex h-52 items-center justify-center bg-gray-950/3 px-4">{picture}</div>
      <div className="flex flex-col gap-1 p-5">
        <span className="text-base font-medium text-gray-900">{title}</span>
        <span className="text-sm text-gray-600">{text}</span>
        <span className="mt-3 flex min-w-0 items-center gap-1 text-sm font-medium text-gray-900">
          <span className="truncate">{action}</span>
          <ArrowRightRegular className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5" />
        </span>
      </div>
    </AriaButton>
  );
}

// Signed in: the account's cloud workspaces (or a first one to make), and a way out.
function CloudSignedIn({ model }: { model: StartModel }) {
  return (
    <div className="flex flex-col gap-3">
      {model.workspaces.length > 0 ? (
        <ul aria-label="Cloud workspaces" className="-mx-2 flex flex-col">
          <CloudRows model={model} />
        </ul>
      ) : (
        <NewWorkspace model={model} />
      )}
      <Account model={model} />
      {model.cloudError && <Alert>{model.cloudError}</Alert>}
    </div>
  );
}

function FolderRows({ model }: { model: StartModel }) {
  return model.folders.map((folder) => (
    <WorkspaceRow
      key={folder.id}
      icon={<FolderOpenRegular className="size-4 icon-muted" />}
      name={folder.name}
      detail={folder.path ? displayPath(folder.path) : "Folder"}
      onOpen={() => void model.openFolder({ id: folder.id, name: folder.name, path: folder.path })}
      onRemove={() => void model.forgetFolder(folder.id)}
    />
  ));
}

function CloudRows({ model }: { model: StartModel }) {
  return model.workspaces.map((w) => (
    <WorkspaceRow
      key={w.id}
      icon={<SpaceIcon seed={w.name} image={w.image} size={18} />}
      name={w.name}
      detail="Lydie Cloud"
      onOpen={() => void model.openCloud(w.id)}
    />
  ));
}

type WorkspaceRowProps = {
  icon: ReactNode;
  name: string;
  detail: string;
  onOpen: () => void;
  onRemove?: () => void;
};

function WorkspaceRow({ icon, name, detail, onOpen, onRemove }: WorkspaceRowProps) {
  return (
    // The overlays are on the row so they cover the remove button too; pressed comes from the
    // open button only, as the remove button shows its own.
    <li className="group relative flex shrink-0 items-center rounded-lg hover:bg-gray-950/5 has-[>[data-pressed]:first-child]:bg-gray-950/8">
      <AriaButton
        onPress={onOpen}
        className={focusRing({
          className: `flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1.5 pl-2 text-left ${onRemove ? "pr-9" : "pr-2"}`,
        })}
      >
        <span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-gray-900">{name}</span>
          <span className="truncate text-xs text-gray-500" title={detail}>
            {detail}
          </span>
        </span>
      </AriaButton>
      {onRemove && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${name} from the list`}
          onPress={onRemove}
          className="absolute right-1.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        >
          <CloseRegular className="size-3.5 icon-muted" />
        </Button>
      )}
    </li>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-red-600">
      {children}
    </p>
  );
}

function NewWorkspace({ model }: { model: StartModel }) {
  const [name, setName] = useState("");
  // Made already: trying again only opens it.
  const made = useRef<string | null>(null);
  const create = useAsyncAction(async () => {
    if (!made.current) {
      const created = unwrap(
        await model.start.client.request("createWorkspace", {
          name: name.trim(),
          gettingStarted: true,
        }),
      );
      made.current = created.id;
      rememberWelcome(created.id);
    }
    await model.openCloud(made.current);
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void create.run();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <TextField label="New cloud workspace" isRequired value={name} onChange={setName} />
      <Button type="submit" isPending={create.pending} isDisabled={!name.trim()}>
        Create workspace
      </Button>
      {create.error !== undefined && <Alert>{message(create.error)}</Alert>}
    </form>
  );
}

// A provider sign-in in the browser that did not come back signed in; null when it was cancelled here.
function providerMessage(error: unknown, name: string): string | null {
  const code = (error as { code?: string } | null)?.code ?? "";
  if (code === "cancelled" || code === "superseded") return null;
  if (code === "access_denied") return `${name} sign-in was cancelled.`;
  if (code === "timeout") return "The sign-in in your browser took too long. Try again.";
  if (code === "unavailable") return message(error);
  if (code.toLowerCase().includes("account_not_linked")) {
    return "There is already a Lydie account with this email. Sign in the way you did before.";
  }
  return `Signing in with ${name} did not work. Try again.`;
}

function SignIn({ model }: { model: StartModel }) {
  const { start } = model;
  const [state, send] = useReducer(authReducer, "sign-in", initialAuth);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [offersApple, setOffersApple] = useState(false);
  useEffect(() => {
    let isLive = true;
    void start.client
      .request("signInProviders", null)
      .then((all) => isLive && setOffersApple(all.includes("apple")));
    return () => {
      isLive = false;
    };
  }, [start]);
  // A window that was meant to open a workspace opens it once signed in.
  const signedIn = () => {
    send({ type: "done" });
    if (start.info.wanted) window.location.reload();
  };
  const continueWith = async (provider: AuthProvider) => {
    if (state.step !== "credentials" || state.pending) return;
    send({ type: "provider" });
    const failed = await start.client.request("signInWith", { provider }).then(
      (wire) => void unwrap(wire),
      (e: unknown) => ({ error: e }),
    );
    if (failed)
      send({
        type: "failed",
        error: providerMessage(failed.error, provider === "apple" ? "Apple" : "Google"),
      });
    else signedIn();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (state.step !== "credentials" || state.pending) return;
    send({ type: "submit" });
    const input = { email: email.trim(), password };
    // Not `try`: the React Compiler skips a component with a condition inside one.
    const failed = await start.client
      .request(state.mode === "sign-up" ? "signUp" : "signIn", input)
      .then(
        (wire) => void unwrap(wire),
        (e: unknown) => ({ error: e as HostedApiError }),
      );
    if (!failed) return signedIn();
    if (failed.error.code === TWO_FACTOR_REQUIRED) {
      setPassword("");
      setCode("");
      return send({ type: "two-factor" });
    }
    send({ type: "failed", error: message(failed.error) });
  };
  const verify = async () => {
    if (state.step !== "second-factor" || state.pending) return;
    send({ type: "submit" });
    const failed = await start.client
      .request("verifySignIn", { code: code.trim(), method: state.method })
      .then(
        (wire) => void unwrap(wire),
        (e: unknown) => ({ error: e as HostedApiError }),
      );
    if (!failed) return signedIn();
    const next = secondFactorFailure(failed.error);
    if (next.type === "expired") setCode("");
    send(next);
  };
  if (state.step === "forgot") {
    return (
      <ForgotPasswordForm
        email={email}
        onEmailChange={setEmail}
        request={async (address) =>
          void unwrap(await start.client.request("requestPasswordReset", { email: address }))
        }
        onBack={() => send({ type: "back" })}
        autoFocus
      />
    );
  }
  if (state.step === "second-factor") {
    return (
      <SecondFactorForm
        method={state.method}
        code={code}
        onCodeChange={setCode}
        pending={state.pending}
        error={state.error}
        onSubmit={() => void verify()}
        onSwitchMethod={() => {
          setCode("");
          send({ type: "method" });
        }}
      />
    );
  }
  const { mode, error } = state;
  const waiting = state.pending === "provider";
  const busy = state.pending === "password";
  const signUp = mode === "sign-up";
  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      {start.info.wanted && (
        <p className="text-sm text-gray-600">Sign in to open your cloud workspace.</p>
      )}
      {waiting ? (
        <div className="flex h-[30px] items-center justify-between gap-3 rounded-lg bg-gray-950/4 pr-1 pl-3 text-sm text-gray-700">
          <span>Continue in your browser…</span>
          <Button
            variant="ghost"
            size="xs"
            onPress={() => void start.client.request("cancelSignInWith", null)}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <>
          <Button
            variant="secondary"
            className="gap-2"
            isDisabled={busy}
            onPress={() => void continueWith("google")}
          >
            <GoogleIcon className="size-4 shrink-0" />
            Continue with Google
          </Button>
          {offersApple && (
            <AppleButton isDisabled={busy} onPress={() => void continueWith("apple")} />
          )}
        </>
      )}
      <div className="flex items-center gap-2 text-xs text-gray-400" aria-hidden>
        <span className="h-px grow bg-gray-950/8" />
        or
        <span className="h-px grow bg-gray-950/8" />
      </div>
      <TextField
        label="Email"
        type="email"
        isRequired
        value={email}
        onChange={setEmail}
        autoComplete="email"
      />
      <TextField
        label="Password"
        type="password"
        isRequired
        minLength={signUp ? 8 : undefined}
        value={password}
        onChange={setPassword}
        autoComplete={signUp ? "new-password" : "current-password"}
        description={signUp ? "At least 8 characters." : undefined}
      />
      {mode === "sign-in" && (
        <Button
          variant="ghost"
          size="xs"
          className="-mt-1.5 self-end"
          isDisabled={state.pending !== null}
          onPress={() => send({ type: "forgot" })}
        >
          Forgot password?
        </Button>
      )}
      {error && <Alert>{error}</Alert>}
      <div className="flex items-center gap-2">
        <Button
          variant="ghost"
          isDisabled={state.pending !== null}
          onPress={() => send({ type: "mode", mode: signUp ? "sign-in" : "sign-up" })}
        >
          {signUp ? "I have an account" : "Create an account"}
        </Button>
        <Button type="submit" className="flex-1" isPending={busy} isDisabled={waiting}>
          {signUp ? "Create account" : "Sign in"}
        </Button>
      </div>
    </form>
  );
}

// Signed in: who, and a way out.
function Account({ model }: { model: StartModel }) {
  if (!model.user) return null;
  return (
    <div className="flex items-center justify-between gap-2 text-sm text-gray-600">
      <span className="min-w-0 truncate">Signed in as {model.user.email}</span>
      <Button variant="ghost" size="sm" onPress={model.signOut}>
        Sign out
      </Button>
    </div>
  );
}
