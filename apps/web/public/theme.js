// Applies the saved theme, reduced motion, text size and font before the first paint, so a dark window
// does not flash white while the app loads. A classic script from the same origin, because the desktop CSP forbids inline ones.
// Mirrors applyPreferences in plugins/settings/src/preferences.ts, which takes over once loaded
// (a plugin's `app.storage` keys are stored as `lydie:plugin:<plugin id>:<key>`; before that, and so
// on a device that has not opened the app since, `lydie:plugin:<key>`).
(function () {
  var theme = "light";
  try {
    var raw =
      localStorage.getItem("lydie:plugin:settings:appearance.theme") ||
      localStorage.getItem("lydie:plugin:appearance.theme");
    if (raw) theme = JSON.parse(raw);
  } catch (_) {}
  var dark =
    theme === "dark" ||
    (theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.classList.toggle("system", theme !== "light" && theme !== "dark");
  // "Reduce motion", for the loading screen.
  try {
    root.toggleAttribute(
      "data-reduce-motion",
      localStorage.getItem("lydie:plugin:settings:appearance.reduceMotion") === "true",
    );
  } catch (_) {}
  // The document's text size and font, so a page drawn before the settings plugin starts does not jump.
  try {
    var size = JSON.parse(
      localStorage.getItem("lydie:plugin:settings:editor.fontSize") ||
        localStorage.getItem("lydie:plugin:editor.fontSize") ||
        "null",
    );
    if (typeof size === "number" && size !== 16) {
      root.style.setProperty("--editor-font-size", size + "px");
    }
    var font = JSON.parse(localStorage.getItem("lydie:plugin:settings:editor.font") || "null");
    if (font === "serif" || font === "mono") root.dataset.editorFont = font;
  } catch (_) {}
  // The desktop's OS, for what is styled per system (scrollbars in src/index.css).
  try {
    var os = window.lydiePlatform && window.lydiePlatform.capabilities.os;
    if (os) root.dataset.os = os;
  } catch (_) {}
})();
