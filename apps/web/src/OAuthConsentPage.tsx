// `/oauth/consent?request=<id>`: an app asks to use the hosted MCP server for the signed-in person.
// Sign in (inline) first, then see who asks for what, pick the workspace, and approve or deny.
import type { HostedWorkspaceSummary } from "@lydie/plugin-api/hosted";
import {
  Button,
  ErrorState,
  Heading,
  LoadingState,
  ScribbleIcon,
  Select,
  SelectItem,
} from "@lydie/ui";
import { useEffect, useRef, useState } from "react";

import { toHostedError } from "./hosted.ts";
import {
  decide,
  describeScope,
  loadRequest,
  redirectOf,
  safeLogo,
  workspacesFor,
} from "./oauth-consent.ts";
import type { ConsentRequest, LoadResult, Redirect } from "./oauth-consent.ts";
import { api, AuthForm, session, useSessionState } from "./standalone.tsx";

const NEW_WORKSPACE = "My notes";

type ConsentPhase =
  | { kind: "idle" }
  | { kind: "creating"; approve: true }
  | { kind: "deciding"; approve: boolean }
  | { kind: "redirecting"; approve: boolean }
  | { kind: "failed"; error: string };

type Workspaces =
  | { kind: "loading" }
  | { kind: "failed"; error: string }
  // `guestOnly`: the account has workspaces, but is a guest in all of them.
  | { kind: "ready"; list: HostedWorkspaceSummary[]; guestOnly: boolean };

// The server's own words: it may refuse for a reason only it knows.
const message = (error: unknown) => toHostedError(error).message;

export function OAuthConsentPage() {
  const id = new URLSearchParams(window.location.search).get("request") ?? "";
  const state = useSessionState();
  const [restored, setRestored] = useState(false);
  const [load, setLoad] = useState<LoadResult | null>(null);
  const signedIn = state.status === "signed-in";

  useEffect(() => {
    void session.restore().finally(() => setRestored(true));
  }, []);

  useEffect(() => {
    if (!signedIn || !id) return;
    void loadRequest(api, id).then(setLoad);
  }, [signedIn, id]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas p-6">
      <div
        className="w-full max-w-sm rounded-xl bg-surface p-6 shadow-surface ring ring-gray-950/5"
        data-testid="oauth-consent"
      >
        {!id ? (
          <ErrorState
            title="This link is incomplete"
            error={new Error("No request in the link.")}
          />
        ) : !restored ? (
          <LoadingState label="Loading" />
        ) : !signedIn ? (
          <div className="flex flex-col gap-4">
            <div>
              <Heading level={1} className="text-lg font-medium text-gray-900">
                Sign in to Lydie
              </Heading>
              <p className="mt-1 text-sm text-gray-600">
                An app wants to connect to your Lydie account. Sign in to continue.
              </p>
            </div>
            <AuthForm initialMode="sign-in" />
          </div>
        ) : !load ? (
          <LoadingState label="Loading the request" />
        ) : load.status === "gone" ? (
          <ErrorState
            title="This request has expired"
            error={new Error("Go back to the app and connect again.")}
          />
        ) : load.status === "error" ? (
          <ErrorState title="Could not load the request" error={new Error(load.message)} />
        ) : (
          <Consent request={load.request} email={state.user.email} />
        )}
      </div>
    </div>
  );
}

function Consent({ request: req, email }: { request: ConsentRequest; email: string }) {
  const [workspaces, setWorkspaces] = useState<Workspaces>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [phase, setPhase] = useState<ConsentPhase>({ kind: "idle" });
  // Two calls in one tick would both see the same render's phase.
  const deciding = useRef(false);
  const logo = safeLogo(req.client.logoUri);

  const { scopes } = req;
  useEffect(() => {
    let current = true;
    session.workspaces().then(
      (all) => {
        if (!current) return;
        const list = workspacesFor(scopes, all);
        setWorkspaces({ kind: "ready", list, guestOnly: all.length > 0 && list.length === 0 });
        setWorkspaceId(list[0]?.id ?? null);
      },
      (e: unknown) => {
        if (current) setWorkspaces({ kind: "failed", error: message(e) });
      },
    );
    return () => {
      current = false;
    };
  }, [scopes, attempt]);

  const list = workspaces.kind === "ready" ? workspaces.list : [];
  // Someone who signed up to connect an app has no workspace yet: approving makes one for it.
  const none = workspaces.kind === "ready" && list.length === 0;
  const target = async (): Promise<string | null> => {
    if (!none) return workspaceId;
    const created = await session.createWorkspace({ name: NEW_WORKSPACE, gettingStarted: true });
    // Chosen from then on: approving again after a failure does not make a second one.
    setWorkspaces({ kind: "ready", list: [created], guestOnly: false });
    setWorkspaceId(created.id);
    return created.id;
  };

  const send = async (approve: boolean) => {
    if (deciding.current) return;
    deciding.current = true;
    setPhase(approve && none ? { kind: "creating", approve } : { kind: "deciding", approve });
    // Not `try`: the React Compiler skips a component with a condition inside one.
    const decided = await (approve ? target() : Promise.resolve(null))
      .then((chosen) => {
        setPhase({ kind: "deciding", approve });
        return decide(api, req.id, { approve, ...(chosen ? { workspaceId: chosen } : {}) });
      })
      .then(
        (url) => ({ url }),
        (e: unknown) => ({ error: message(e) }),
      );
    if ("error" in decided) {
      deciding.current = false;
      setPhase({ kind: "failed", error: decided.error });
      return;
    }
    setPhase({ kind: "redirecting", approve });
    window.location.assign(decided.url);
  };
  const busy =
    phase.kind === "creating" || phase.kind === "deciding" || phase.kind === "redirecting";
  const pressed = busy ? (phase.approve ? "approve" : "deny") : null;
  const error = phase.kind === "failed" ? phase.error : null;
  const redirect = redirectOf(req.client.redirectHost);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        {logo ? (
          <img src={logo} alt="" className="size-10 shrink-0 rounded-lg" />
        ) : (
          <ScribbleIcon seed={req.client.name} size={40} shape="squircle" />
        )}
        <div className="min-w-0">
          <Heading level={1} className="text-lg font-medium text-gray-900">
            {req.client.name} wants to use Lydie
          </Heading>
          <p className="text-xs text-gray-500">
            It will send you back to <RedirectTarget redirect={redirect} />
            {req.client.uri ? ` · ${req.client.uri}` : ""}
          </p>
          {redirect.kind !== "clipper" && (
            <p className="mt-1 text-xs text-gray-500">
              {req.client.uri
                ? "The name and site are what the app says about itself."
                : "The name is what the app says about itself."}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-gray-700">As {email}, it will be able to:</p>
        <ul className="list-disc pl-5 text-sm text-gray-700" aria-label="Permissions">
          {req.scopes.map((scope) => (
            <li key={scope}>{describeScope(scope)}</li>
          ))}
        </ul>
      </div>
      {list.length > 0 && (
        <Select
          label="Workspace"
          selectedKey={workspaceId}
          onSelectionChange={(key) => setWorkspaceId(String(key))}
        >
          {list.map((w) => (
            <SelectItem key={w.id} id={w.id}>
              {w.name}
            </SelectItem>
          ))}
        </Select>
      )}
      {none && (
        <p className="text-sm text-gray-600">
          {workspaces.kind === "ready" && workspaces.guestOnly
            ? "You are a guest in your cloud workspaces, and guests have no inbox there."
            : "You have no cloud workspace yet."}{" "}
          Approving creates one called “{NEW_WORKSPACE}” for it to work in.
        </p>
      )}
      {workspaces.kind === "failed" && (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-red-600">
            Could not load your workspaces: {workspaces.error}
          </p>
          <Button
            size="sm"
            variant="secondary"
            onPress={() => {
              setWorkspaces({ kind: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          isPending={pressed === "deny"}
          isDisabled={busy}
          onPress={() => void send(false)}
        >
          Deny
        </Button>
        <Button
          isPending={pressed === "approve"}
          isDisabled={(!workspaceId && !none) || busy}
          onPress={() => void send(true)}
        >
          Approve
        </Button>
      </div>
    </div>
  );
}

function RedirectTarget({ redirect }: { redirect: Redirect }) {
  switch (redirect.kind) {
    case "clipper":
      return "your browser";
    case "extension":
      return (
        <>
          a browser extension (<code className="break-all">{redirect.id}</code>)
        </>
      );
    case "site":
      return redirect.host;
  }
}
