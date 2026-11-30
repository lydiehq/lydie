// Which Hunspell dictionaries the spellchecker uses on Windows and Linux (Electron-free). macOS
// uses the system's spellchecker, which detects the language by itself. Elsewhere Chromium only
// checks the OS locale's language unless told otherwise, so every language the person prefers
// (`app.getPreferredSystemLanguages()`) that has a dictionary is turned on.

// Each language is a dictionary Chromium downloads and keeps in memory.
const MAX_LANGUAGES = 3;

export function spellCheckerLanguages(
  preferred: readonly string[],
  available: readonly string[],
): string[] {
  const byLower = new Map(available.map((code) => [code.toLowerCase(), code]));
  const chosen: string[] = [];
  const add = (code: string | undefined) => {
    if (code && !chosen.includes(code) && chosen.length < MAX_LANGUAGES) chosen.push(code);
  };
  for (const tag of preferred) {
    const parts = tag.replace(/_/g, "-").split("-").filter(Boolean);
    const language = parts[0]?.toLowerCase();
    if (!language) continue;
    // "zh-Hans-CN" → also "zh-CN"; "de-CH" has no dictionary of its own → "de", then "de-DE".
    const region = parts.slice(1).find((part) => /^([a-z]{2}|\d{3})$/i.test(part));
    const exact =
      byLower.get(tag.toLowerCase()) ??
      (region ? byLower.get(`${language}-${region.toLowerCase()}`) : undefined);
    const sameLanguage =
      byLower.get(language) ??
      available.find((code) => code.toLowerCase().startsWith(`${language}-`));
    add(exact ?? sameLanguage);
  }
  return chosen;
}
