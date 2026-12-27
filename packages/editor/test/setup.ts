// Preloaded by `bun test` (see bunfig.toml): a happy-dom window for React and ProseMirror tests.
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// A page URL and stylesheets that "load" at once: math waits for KaTeX's stylesheet.
GlobalRegistrator.register({
  url: "http://localhost/",
  settings: { disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true },
});

// Tells React that tests wrap updates in act().
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
