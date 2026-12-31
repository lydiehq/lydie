import { useApp, useDeviceSetting } from "@lydie/plugin-api";
import {
  Radio,
  RadioGroup,
  Select,
  SelectItem,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  Switch,
} from "@lydie/plugin-api/ui";

import { KeepRunningSection } from "../KeepRunningSetting.tsx";
import { DEFAULTS, EDITOR_FONTS, FONT_SIZES, LINE_WIDTHS, PREFS } from "../preferences.ts";
import type { EditorFont, LineWidth, Theme } from "../preferences.ts";
import { PrivacySection } from "../PrivacySetting.tsx";

// How Lydie looks and behaves for the person at this device, whatever workspace is open.
export function PreferencesPage() {
  const app = useApp();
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

  return (
    <SettingsSections>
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
    </SettingsSections>
  );
}
