import { describe, expect, test } from "bun:test";

import {
  browserName,
  bugReportUrl,
  describeEnvironment,
  emailUrl,
  type FeedbackContext,
  systemName,
} from "./links.ts";

const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const LINUX_FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const WINDOWS_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const ELECTRON_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Lydie/2.0.0 Chrome/130.0.0.0 Electron/33.0.0 Safari/537.36";

const context = (over: Partial<FeedbackContext> = {}): FeedbackContext => ({
  version: "2.0.0-alpha.4",
  shell: "web",
  mode: "local",
  userAgent: MAC_CHROME,
  ...over,
});

describe("systemName and browserName", () => {
  test("read the system and browser from common user agents", () => {
    expect(systemName(MAC_CHROME)).toBe("macOS");
    expect(systemName(LINUX_FIREFOX)).toBe("Linux");
    expect(systemName(WINDOWS_EDGE)).toBe("Windows");
    expect(systemName("something else")).toBeNull();
    expect(browserName(MAC_CHROME)).toBe("Chrome");
    expect(browserName(MAC_SAFARI)).toBe("Safari");
    expect(browserName(LINUX_FIREFOX)).toBe("Firefox");
    expect(browserName(WINDOWS_EDGE)).toBe("Edge");
  });
});

describe("describeEnvironment", () => {
  test("names the browser on the web, and where the workspace lives", () => {
    expect(describeEnvironment(context())).toBe("web, Chrome on macOS, browser");
    expect(describeEnvironment(context({ mode: "synced", userAgent: LINUX_FIREFOX }))).toBe(
      "web, Firefox on Linux, cloud",
    );
  });

  test("names the system on the desktop", () => {
    expect(describeEnvironment(context({ shell: "desktop", userAgent: ELECTRON_MAC }))).toBe(
      "desktop, macOS, folder",
    );
    expect(
      describeEnvironment(context({ shell: "desktop", mode: "synced", userAgent: ELECTRON_MAC })),
    ).toBe("desktop, macOS, cloud");
  });

  test("leaves out what it does not know", () => {
    expect(describeEnvironment(context({ shell: null, userAgent: "?" }))).toBe("browser");
  });
});

describe("bugReportUrl", () => {
  test("opens the bug form with the version and environment filled in", () => {
    const url = new URL(bugReportUrl(context()));
    expect(url.origin + url.pathname).toBe("https://github.com/lydiehq/lydie/issues/new");
    expect(url.searchParams.get("template")).toBe("bug_report.yml");
    expect(url.searchParams.get("version")).toBe("2.0.0-alpha.4");
    expect(url.searchParams.get("environment")).toBe("web, Chrome on macOS, browser");
  });

  test("leaves the version out when it is unknown", () => {
    const url = new URL(bugReportUrl(context({ version: null })));
    expect(url.searchParams.has("version")).toBe(false);
  });
});

describe("emailUrl", () => {
  test("drafts a mail with the version under the message", () => {
    const url = emailUrl(context());
    expect(url.startsWith("mailto:contact@lydie.co?")).toBe(true);
    const params = new URLSearchParams(url.slice(url.indexOf("?") + 1));
    expect(params.get("subject")).toBe("Feedback on Lydie");
    expect(params.get("body")).toBe("\n\n--\nLydie 2.0.0-alpha.4, web, Chrome on macOS, browser");
    expect(url).not.toContain("+");
  });
});
