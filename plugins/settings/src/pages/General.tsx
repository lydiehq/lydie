import {
  useApp,
  useDeviceSetting,
  useQuerySelect,
  useStatus,
  useWorkspace,
  useWorkspaceImage,
  useWorkspaceName,
} from "@lydie/plugin-api";
import { useAccount } from "@lydie/plugin-api/hosted";
import {
  AvatarEditor,
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  SettingsCard,
  SettingsCardBlock,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsTextInput,
  Switch,
} from "@lydie/plugin-api/ui";
import { useState } from "react";

import { DeleteWorkspaceSection } from "../DeleteWorkspace.tsx";
import { KeepRunningSection } from "../KeepRunningSetting.tsx";
import { DEFAULTS, EDITOR_FONTS, FONT_SIZES, LINE_WIDTHS, PREFS } from "../preferences.ts";
import type { EditorFont, LineWidth, Theme } from "../preferences.ts";
import { PrivacySection } from "../PrivacySetting.tsx";

// Whoever has the workspace on their own device may change its name; in a cloud workspace, its
// owners and admins may change its name and picture.
function useCanManageWorkspace(): boolean {
  const workspace = useWorkspace();
  const { state } = useAccount();
  const me = state.status === "signed-out" ? null : state.user.id;
  const synced = workspace.mode === "synced";
  const role = useQuerySelect(
    "workspace.members",
    synced ? { workspaceId: workspace.workspaceId } : null,
    (members) => members.data.find((m) => m.userId === me)?.role ?? null,
  );
  return !synced || role === "owner" || role === "admin";
}

// A synced workspace's picture, beside its name in the sidebar and the workspace list.
function WorkspacePicture() {
  const app = useApp();
  const workspace = useWorkspace();
  const image = useWorkspaceImage();
  const name = useWorkspaceName();
  const { api } = useAccount();
  const canChange = useCanManageWorkspace();
  // What was saved, until the synced row catches up (it still holds `over`).
  const [saved, setSaved] = useState<{ image: string | null; over: string | null } | null>(null);
  return (
    <SettingsCardBlock data-testid="workspace-picture">
      <AvatarEditor
        seed={name}
        image={saved && saved.over === image ? saved.image : image}
        shape="squircle"
        title="Picture"
        description={
          canChange
            ? "Everyone in the workspace sees it beside its name."
            : "Owners and admins can change it."
        }
        readOnly={!api || !canChange}
        onSave={async (next) => {
          try {
            await api!.call("workspace.setImage", {
              workspaceId: workspace.workspaceId,
              image: next,
            });
            setSaved({ image: next, over: image });
            app.notify({ title: "Workspace picture saved" });
          } catch (error) {
            app.notify({
              title: "Could not save the workspace picture",
              description: error instanceof Error ? error.message : String(error),
              kind: "error",
            });
            throw error;
          }
        }}
      />
    </SettingsCardBlock>
  );
}

export function GeneralPage() {
  const app = useApp();
  const workspace = useWorkspace();
  const name = useWorkspaceName();
  const status = useStatus();
  const { api } = useAccount();
  const [theme, setTheme] = useDeviceSetting<Theme>(PREFS.theme, DEFAULTS.theme);
  const [reduceMotion, setReduceMotion] = useDeviceSetting(
    PREFS.reduceMotion,
    DEFAULTS.reduceMotion,
  );
  const [font, setFont] = useDeviceSetting<EditorFont>(PREFS.font, DEFAULTS.font);
  const [fontSize, setFontSize] = useDeviceSetting(PREFS.fontSize, DEFAULTS.fontSize);
  const [lineWidth, setLineWidth] = useDeviceSetting<LineWidth>(
    PREFS.lineWidth,
    DEFAULTS.lineWidth,
  );
  const [spellcheck, setSpellcheck] = useDeviceSetting(PREFS.spellcheck, DEFAULTS.spellcheck);

  const hosted = api?.scope.kind === "hosted";
  const canManage = useCanManageWorkspace();
  const folder = Boolean(app.services?.vault);
  const canRename = canManage && !folder;

  return (
    <SettingsSections>
      <SettingsSection title="Workspace">
        <SettingsCard>
          {hosted && <WorkspacePicture />}
          <SettingsRow
            label="Name"
            htmlFor="settings-workspace-name"
            description={
              folder
                ? "This workspace's name is set by its folder."
                : !canManage
                  ? "Owners and admins can change it."
                  : workspace.mode === "synced"
                    ? "Everyone in the workspace sees it."
                    : undefined
            }
          >
            <SettingsTextInput
              id="settings-workspace-name"
              value={name}
              required
              disabled={!canRename}
              onSave={(next) =>
                app.backend.ops.workspace.rename(
                  { workspaceId: workspace.workspaceId, name: next },
                  { history: false },
                )
              }
            />
          </SettingsRow>
          <SettingsRow label="Stored">
            <span className="text-sm text-gray-600">
              {workspace.mode === "synced"
                ? "In your account, with a copy on this device"
                : workspace.persistent
                  ? "On this device"
                  : "In memory only (lost when the tab closes)"}
            </span>
          </SettingsRow>
          <SettingsRow label="Sync">
            <span className="text-sm text-gray-600">
              {status.sync === "local-only" ? "Off" : status.sync}
            </span>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Appearance" description="Applies to this device.">
        <SettingsCard>
          <SettingsRow label="Theme">
            <RadioGroup
              aria-label="Theme"
              orientation="horizontal"
              value={theme}
              onChange={(value) => setTheme(value as Theme)}
            >
              <Radio value="light">Light</Radio>
              <Radio value="dark">Dark</Radio>
              <Radio value="system">System</Radio>
            </RadioGroup>
          </SettingsRow>
          <SettingsRow
            label="Reduce motion"
            description="Fewer animations and transitions. When off, Lydie follows your system's setting."
          >
            <Switch
              aria-label="Reduce motion"
              isSelected={reduceMotion}
              onChange={setReduceMotion}
            />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Editor" description="Applies to this device.">
        <SettingsCard>
          <SettingsRow label="Font" description="For the text and headings of every page.">
            <RadioGroup
              aria-label="Font"
              orientation="horizontal"
              value={font}
              onChange={(value) => setFont(value as EditorFont)}
            >
              {Object.entries(EDITOR_FONTS).map(([id, option]) => (
                <Radio key={id} value={id} style={{ fontFamily: option.family }}>
                  {option.label}
                </Radio>
              ))}
            </RadioGroup>
          </SettingsRow>
          <SettingsRow
            label="Font size"
            description={
              // The desktop's View menu has these keys; a browser keeps them for its zoom.
              app.shortcuts
                ? `${app.formatKeybinding("Mod+=")} and ${app.formatKeybinding("Mod+-")} change it, ${app.formatKeybinding("Mod+0")} resets it.`
                : undefined
            }
          >
            <Select
              aria-label="Font size"
              className="w-36"
              selectedKey={String(fontSize)}
              onSelectionChange={(key) => setFontSize(Number(key))}
            >
              {FONT_SIZES.map((size) => (
                <SelectItem key={size} id={String(size)}>
                  {`${size} px`}
                </SelectItem>
              ))}
            </Select>
          </SettingsRow>
          <SettingsRow label="Line width" description="How wide the text column is.">
            <Select
              aria-label="Line width"
              className="w-36"
              selectedKey={lineWidth}
              onSelectionChange={(key) => setLineWidth(key as LineWidth)}
            >
              {Object.entries(LINE_WIDTHS).map(([id, width]) => (
                <SelectItem key={id} id={id}>
                  {width.label}
                </SelectItem>
              ))}
            </Select>
          </SettingsRow>
          <SettingsRow label="Check spelling" description="Underline misspelled words.">
            <Switch aria-label="Check spelling" isSelected={spellcheck} onChange={setSpellcheck} />
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <KeepRunningSection />
      <PrivacySection />
      <DeleteWorkspaceSection />
    </SettingsSections>
  );
}
