import { formatRelativeTime, useApp } from "@lydie/plugin-api";
import { useAccount, useHostedQuery } from "@lydie/plugin-api/hosted";
import {
  Button,
  EmptyState,
  SettingsCard,
  SettingsCardBlock,
  SettingsCardEmpty,
  SettingsListItem,
  SettingsRow,
  SettingsSection,
  SettingsSections,
} from "@lydie/plugin-api/ui";
import { useEffect, useState } from "react";

import { AccessSections } from "./Access.tsx";
import { ChangePasswordDialog } from "./ChangePasswordDialog.tsx";
import { errorMessage, providerNames } from "./format.ts";
import { keepFocus } from "./keep-focus.ts";
import { TwoFactorDialog } from "./TwoFactorDialog.tsx";
import type { TwoFactorAction } from "./TwoFactorDialog.tsx";

// Everything that can get at the account, each ended where it is listed: signing out devices or a new
// password ends no token and no app.
export function SecurityPage() {
  const app = useApp();
  const { api, state } = useAccount();
  const methods = useSignInMethods();
  if (!api) return <EmptyState title="Accounts are not available in this window" />;
  if (state.status !== "signed-in") {
    return (
      <EmptyState
        title="Not signed in"
        description="Sign in to see what has access to your account."
        action={
          <Button size="sm" onPress={() => app.overlays.open("account.signIn")}>
            Sign in
          </Button>
        }
      />
    );
  }
  return (
    <SettingsSections>
      <PasswordSection methods={methods} />
      <DevicesSection />
      <AccessSections key={state.user.id} api={api} />
    </SettingsSections>
  );
}

// How the account can sign in: null while unknown (or offline), when the rows offer nothing they
// might have to take back.
export function useSignInMethods(): readonly string[] | null {
  const { api, state } = useAccount();
  const user = state.status === "signed-in" ? state.user.id : null;
  const [methods, setMethods] = useState<readonly string[] | null>(null);
  useEffect(() => {
    if (!api || !user) return;
    let live = true;
    api.signInMethods().then(
      (all) => live && setMethods(all),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, user]);
  return methods;
}

function PasswordSection({ methods }: { methods: readonly string[] | null }) {
  const { api, state } = useAccount();
  const [action, setAction] = useState<TwoFactorAction | "password" | null>(null);
  const twoFactor = api?.twoFactor ?? null;
  if (!twoFactor || state.status !== "signed-in") return null;
  const on = state.user.twoFactorEnabled === true;
  const hasPassword = methods?.includes("credential") ?? null;
  const providers = providerNames(methods ?? []);
  return (
    <SettingsSection title="Signing in">
      <SettingsCard>
        {providers && (
          <SettingsRow label="Sign-in" description={`Using Sign in with ${providers}.`} />
        )}
        {/* An account that signs in only with a provider has no password to change. */}
        {hasPassword && (
          <SettingsRow label="Password" description="The password you sign in with.">
            <Button size="sm" variant="secondary" onPress={() => setAction("password")}>
              Change password…
            </Button>
          </SettingsRow>
        )}
        <SettingsRow
          label="Two-step verification"
          description={
            hasPassword === false
              ? `You sign in with ${providers ?? "another service"}, so your account there protects Lydie.`
              : on
                ? "On. Signing in with your password also asks for a code from your authenticator app. Signing in with Google or Apple relies on your account there."
                : "Ask for a code from an authenticator app when you sign in with your password."
          }
        >
          <span className="sr-only" data-testid="two-factor-status">
            {on ? "on" : "off"}
          </span>
          {hasPassword &&
            (on ? (
              <>
                <Button size="sm" variant="secondary" onPress={() => setAction("backupCodes")}>
                  New backup codes…
                </Button>
                <Button size="sm" variant="secondary" onPress={() => setAction("disable")}>
                  Turn off…
                </Button>
              </>
            ) : (
              <Button size="sm" onPress={() => setAction("enable")}>
                Turn on…
              </Button>
            ))}
        </SettingsRow>
      </SettingsCard>
      {action === "password" ? (
        <ChangePasswordDialog close={() => setAction(null)} />
      ) : (
        action && <TwoFactorDialog action={action} close={() => setAction(null)} />
      )}
    </SettingsSection>
  );
}

function DevicesSection() {
  const app = useApp();
  const { api, state } = useAccount();
  const signedIn = state.status === "signed-in";
  const sessions = useHostedQuery("authSession.list", signedIn ? {} : null);
  const [error, setError] = useState<string | null>(null);
  if (!api || !signedIn) return null;
  // This device first, then the rest as the server orders them (most recently active first).
  const list = [...(sessions.data?.sessions ?? [])].sort(
    (x, y) => Number(y.current) - Number(x.current),
  );
  const others = list.filter((s) => !s.current);

  const signOut = async (button: Element, ids: string[], all: boolean) => {
    const moveFocus = keepFocus(button);
    setError(null);
    sessions.setData((d) => d && { sessions: d.sessions.filter((s) => !ids.includes(s.id)) });
    try {
      if (all) await api.call("authSession.revokeOthers", {});
      else await Promise.all(ids.map((id) => api.call("authSession.revoke", { sessionId: id })));
    } catch (e) {
      setError(errorMessage(e));
    }
    await sessions.reload();
    moveFocus();
  };

  return (
    <SettingsSection
      title="Signed-in devices"
      description="Where your account is signed in. Sign out a device you do not recognise or no longer use."
    >
      <SettingsCard>
        {sessions.error && !sessions.data ? (
          <SettingsCardEmpty role="alert">{errorMessage(sessions.error)}</SettingsCardEmpty>
        ) : sessions.isLoading && !sessions.data ? (
          <SettingsCardEmpty>Loading…</SettingsCardEmpty>
        ) : (
          list.map((s) => (
            <SettingsListItem
              key={s.id}
              data-testid="signed-in-device"
              wrap
              title={s.device}
              meta={[
                s.current ? "This device" : `Active ${formatRelativeTime(s.lastActiveAt)}`,
                s.ipAddress,
                `Signed in ${new Date(s.createdAt).toLocaleDateString()}`,
              ]}
              trailing={
                !s.current && (
                  <Button
                    size="xs"
                    variant="ghost"
                    // Two of a kind have one name.
                    aria-label={`Sign out ${s.device}, signed in ${new Date(s.createdAt).toLocaleString()}`}
                    onPress={async ({ target }) => {
                      if (
                        !(await app.confirm({
                          message: `Sign out ${s.device}?`,
                          detail:
                            "It has to sign in again to sync. Changes it has not synced yet stay on it.",
                          confirmLabel: "Sign out",
                          destructive: true,
                        }))
                      )
                        return;
                      await signOut(target, [s.id], false);
                    }}
                  >
                    Sign out
                  </Button>
                )
              }
            />
          ))
        )}
        {(others.length > 0 || error) && (
          <SettingsCardBlock className="flex items-center justify-between gap-2">
            {error ? (
              <p role="alert" className="text-xs text-red-600">
                {error}
              </p>
            ) : (
              <span />
            )}
            {others.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                onPress={async ({ target }) => {
                  if (
                    !(await app.confirm({
                      message: "Sign out every other device?",
                      detail: "Only this device stays signed in.",
                      confirmLabel: "Sign out all",
                      destructive: true,
                    }))
                  )
                    return;
                  await signOut(
                    target,
                    others.map((s) => s.id),
                    true,
                  );
                }}
              >
                Sign out all other devices
              </Button>
            )}
          </SettingsCardBlock>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
