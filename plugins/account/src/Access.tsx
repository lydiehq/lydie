import { useApp } from "@lydie/plugin-api";
import { accessLabel, lostAccess } from "@lydie/plugin-api/hosted";
import type { AccountApi, HostedOutput } from "@lydie/plugin-api/hosted";
import {
  Button,
  SettingsCard,
  SettingsCardBlock,
  SettingsCardEmpty,
  SettingsListItem,
  SettingsSection,
} from "@lydie/plugin-api/ui";
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";

import { errorMessage, failureOf } from "./format.ts";
import { keepFocus } from "./keep-focus.ts";

type Of<T> = T & { workspace: string };
type Token = Of<HostedOutput<"apiToken.list">["tokens"][number]>;
type ConnectedApp = Of<HostedOutput<"oauthGrant.list">["grants"][number]>;
type Access = {
  tokens: Token[];
  apps: ConnectedApp[];
  // Workspaces whose list did not load: said, so that a short list is not taken for all there is.
  missing: string[];
};

// Tokens and apps belong to one workspace each; the person's are gathered from all of theirs.
async function loadAccess(api: AccountApi): Promise<Access> {
  const workspaces = await api.workspaces();
  const access: Access = { tokens: [], apps: [], missing: [] };
  const loaded = await Promise.all(
    workspaces.map(({ id: workspaceId }) =>
      Promise.all([
        api.call("apiToken.list", { workspaceId }),
        api.call("oauthGrant.list", { workspaceId }),
      ]).catch(() => null),
    ),
  );
  for (const [i, { name: workspace }] of workspaces.entries()) {
    const lists = loaded[i];
    if (!lists) {
      access.missing.push(workspace);
      continue;
    }
    access.tokens.push(...lists[0].tokens.map((t) => ({ ...t, workspace })));
    access.apps.push(...lists[1].grants.map((g) => ({ ...g, workspace })));
  }
  return access;
}

const day = (at: string) => new Date(at).toLocaleDateString();
const used = (at: string | null) => (at ? `Used ${day(at)}` : "Never used");

export function AccessSections({ api }: { api: AccountApi }) {
  const app = useApp();
  const [access, setAccess] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      loadAccess(api).then(setAccess, (e: unknown) => {
        setError(errorMessage(e));
      }),
    [api],
  );
  useEffect(() => void reload(), [reload]);

  const revoke = async (
    button: Element,
    question: { message: string; detail: string; confirmLabel: string },
    end: () => Promise<unknown>,
  ) => {
    const sure = await app.confirm({
      ...question,
      destructive: true,
    });
    if (!sure) return;
    const moveFocus = keepFocus(button);
    setError(null);
    const failed = await failureOf(end());
    if (failed) setError(errorMessage(failed.error));
    await reload();
    moveFocus();
  };

  const card = (rows: ReactNode[], none: string) => (
    <SettingsCard>
      {access ? (
        // Nothing where not all of it loaded is not "none".
        rows.length > 0 || access.missing.length > 0 ? (
          rows
        ) : (
          <SettingsCardEmpty>{none}</SettingsCardEmpty>
        )
      ) : (
        <SettingsCardEmpty role={error ? "alert" : undefined}>
          {error ?? "Loading…"}
        </SettingsCardEmpty>
      )}
      {access && error && (
        <SettingsCardBlock>
          <p role="alert" className="text-xs text-red-600">
            {error}
          </p>
        </SettingsCardBlock>
      )}
      {access && access.missing.length > 0 && (
        <SettingsCardBlock>
          <p role="alert" className="text-xs text-red-600">
            Not everything is shown: {access.missing.join(", ")} did not answer.
          </p>
        </SettingsCardBlock>
      )}
    </SettingsCard>
  );

  return (
    <>
      <SettingsSection
        title="API tokens"
        description="Your own keys to Lydie's API, in every workspace. They work until you revoke them or they expire, also after a new password. Make one under Agents & API."
      >
        {card(
          (access?.tokens ?? []).map((t) => (
            <SettingsListItem
              key={t.id}
              data-testid="access-token"
              wrap
              title={t.name}
              meta={[
                t.workspace,
                accessLabel(t.scopes),
                `${t.prefix}…`,
                used(t.lastUsedAt),
                t.expiresAt ? `Expires ${day(t.expiresAt)}` : "No expiry",
              ]}
              trailing={
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Revoke ${t.name} in ${t.workspace}`}
                  onPress={({ target }) =>
                    void revoke(
                      target,
                      {
                        message: `Revoke ${t.name}?`,
                        detail: "Anything using it stops working.",
                        confirmLabel: "Revoke",
                      },
                      () => api.call("apiToken.revoke", { tokenId: t.id }),
                    )
                  }
                >
                  Revoke
                </Button>
              }
            />
          )),
          "No API tokens.",
        )}
      </SettingsSection>
      <SettingsSection
        title="Connected apps"
        description="Apps you allowed to act for you, such as Claude, ChatGPT or the web clipper, in every workspace. They stay connected until you disconnect them, also after a new password."
      >
        {card(
          (access?.apps ?? []).map((g) => (
            <SettingsListItem
              key={g.id}
              data-testid="access-app"
              wrap
              title={g.client.name}
              meta={[
                g.workspace,
                accessLabel(g.scopes),
                `Connected ${day(g.createdAt)}`,
                used(g.lastUsedAt),
              ]}
              trailing={
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`Disconnect ${g.client.name} in ${g.workspace}`}
                  onPress={({ target }) =>
                    void revoke(
                      target,
                      {
                        message: `Disconnect ${g.client.name}?`,
                        detail: lostAccess(g.scopes),
                        confirmLabel: "Disconnect",
                      },
                      () => api.call("oauthGrant.revoke", { grantId: g.id }),
                    )
                  }
                >
                  Disconnect
                </Button>
              }
            />
          )),
          "No apps connected.",
        )}
      </SettingsSection>
    </>
  );
}
