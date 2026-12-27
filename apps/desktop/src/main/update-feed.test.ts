import { describe, expect, test } from "bun:test";

import {
  channelFileName,
  channelOf,
  compareVersions,
  newerReleaseTags,
  oldBlockMapPath,
  parseAppUpdateConfig,
  parseVersion,
  releaseTagsFromAtom,
  resolveGithubFeed,
  updateMethod,
} from "./update-feed.ts";

function atom(...tags: string[]): string {
  const entries = tags.map(
    (tag) => `  <entry>
    <id>tag:github.com,2008:Repository/1/${tag}</id>
    <updated>2026-11-15T10:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/lydiehq/lydie/releases/tag/${tag}"/>
    <title>Lydie ${tag}</title>
    <content type="html">No content.</content>
  </entry>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="en-US">
  <id>tag:github.com,2008:https://github.com/lydiehq/lydie/releases</id>
  <link type="text/html" rel="alternate" href="https://github.com/lydiehq/lydie/releases"/>
  <link type="application/atom+xml" rel="self" href="https://github.com/lydiehq/lydie/releases.atom"/>
  <title>Release notes from lydie</title>
${entries.join("\n")}
</feed>`;
}

const config = parseAppUpdateConfig(
  "owner: lydiehq\nrepo: lydie\nprovider: github\nupdaterCacheDirName: lydie-updater\n",
);

function version(text: string) {
  const parsed = parseVersion(text);
  if (!parsed) throw new Error(text);
  return parsed;
}

describe("versions", () => {
  test("semver precedence", () => {
    const ordered = [
      "1.9.9",
      "2.0.0-alpha.1",
      "2.0.0-alpha.2",
      "2.0.0-alpha.10",
      "2.0.0-alpha.beta",
      "2.0.0-beta.1",
      "2.0.0",
      "2.0.1-alpha.1",
      "v2.1.0",
    ];
    for (let i = 1; i < ordered.length; i++) {
      const a = version(ordered[i - 1] ?? "");
      const b = version(ordered[i] ?? "");
      expect(compareVersions(a, b)).toBe(-1);
      expect(compareVersions(b, a)).toBe(1);
    }
    expect(compareVersions(version("2.0.0-alpha.1"), version("v2.0.0-alpha.1"))).toBe(0);
  });

  test("channel is the first prerelease identifier", () => {
    expect(channelOf(version("2.0.0-alpha.1"))).toBe("alpha");
    expect(channelOf(version("2.0.0-beta.3"))).toBe("beta");
    expect(channelOf(version("2.0.0"))).toBe("latest");
    expect(parseVersion("lydie-2")).toBeNull();
  });
});

describe("channelFileName", () => {
  const cases: [platform: "darwin" | "win32" | "linux", arch: string, file: string][] = [
    ["darwin", "arm64", "alpha-mac.yml"],
    ["darwin", "x64", "alpha-mac.yml"],
    ["win32", "x64", "alpha.yml"],
    ["win32", "arm64", "alpha.yml"],
    ["linux", "x64", "alpha-linux.yml"],
    ["linux", "arm64", "alpha-linux-arm64.yml"],
  ];

  test("one file per platform and per arch on Linux, the one electron-updater reads", async () => {
    // The provider electron-updater's GenericProvider extends; it adds the platform to the channel.
    const { Provider } = (await import("electron-updater/out/providers/Provider.js")).default;
    class Probe extends Provider<never> {
      constructor(platform: "darwin" | "win32" | "linux") {
        super({ platform, isUseMultipleRangeRequest: false, executor: null as never });
      }
      file(channel: string) {
        return `${this.getCustomChannelName(channel)}.yml`;
      }
      getLatestVersion(): Promise<never> {
        throw new Error("unused");
      }
      resolveFiles(): never {
        throw new Error("unused");
      }
    }
    const saved = process.env.TEST_UPDATER_ARCH;
    try {
      for (const [platform, arch, file] of cases) {
        // electron-updater reads the Linux arch from process.arch unless this is set.
        process.env.TEST_UPDATER_ARCH = arch;
        expect(channelFileName("alpha", platform, arch)).toBe(file);
        expect(new Probe(platform).file("alpha")).toBe(file);
      }
    } finally {
      if (saved === undefined) delete process.env.TEST_UPDATER_ARCH;
      else process.env.TEST_UPDATER_ARCH = saved;
    }
    expect(channelFileName("latest", "linux", "x64")).toBe("latest-linux.yml");
    expect(() => channelFileName("alpha", "freebsd", "x64")).toThrow();
  });
});

describe("parseAppUpdateConfig", () => {
  test("reads electron-builder's flat yaml", () => {
    expect(
      parseAppUpdateConfig("provider: generic\nurl: 'http://localhost:8080/'\nchannel: alpha"),
    ).toEqual({ provider: "generic", url: "http://localhost:8080/", channel: "alpha" });
  });
});

describe("newerReleaseTags", () => {
  const tags = releaseTagsFromAtom(
    atom(
      "v2.0.0",
      "v2.1.0-beta.1",
      "v2.0.0-alpha.10",
      "v2.0.0-alpha.9",
      "nightly",
      "v2.0.0-alpha.2",
    ),
  );

  test("reads every entry's tag", () => {
    expect(tags).toEqual([
      "v2.0.0",
      "v2.1.0-beta.1",
      "v2.0.0-alpha.10",
      "v2.0.0-alpha.9",
      "nightly",
      "v2.0.0-alpha.2",
    ]);
  });

  test("an alpha build stays on alpha, even when a newer stable or beta is first in the feed", () => {
    expect(newerReleaseTags(tags, "2.0.0-alpha.1")).toEqual([
      "v2.0.0-alpha.10",
      "v2.0.0-alpha.9",
      "v2.0.0-alpha.2",
    ]);
  });

  test("a beta build only sees betas", () => {
    expect(newerReleaseTags(tags, "2.0.0-beta.1")).toEqual(["v2.1.0-beta.1"]);
  });

  test("only versions newer than the running one", () => {
    expect(newerReleaseTags(tags, "2.0.0-alpha.9")).toEqual(["v2.0.0-alpha.10"]);
    expect(newerReleaseTags(tags, "2.0.0-alpha.10")).toEqual([]);
  });

  test("no release on the channel", () => {
    expect(newerReleaseTags(tags, "2.0.0-rc.1")).toEqual([]);
  });
});

describe("updateMethod", () => {
  const build = { packageJson: null as unknown, packageType: null, appImage: undefined };

  test("a macOS build installs only with a Developer ID signature", () => {
    const mac = (packageJson: unknown) =>
      updateMethod({ ...build, platform: "darwin", packageJson });
    expect(mac({ lydie: { signed: true } })).toBe("install");
    expect(mac({ lydie: { signed: false } })).toBe("download");
    expect(mac({ name: "@lydie/desktop" })).toBe("download");
    expect(mac(null)).toBe("download");
  });

  test("Windows installs whatever the signature", () => {
    const packageJson = { lydie: { signed: false } };
    expect(updateMethod({ ...build, platform: "win32", packageJson })).toBe("install");
  });

  test("on Linux only an AppImage installs; a .deb is replaced by hand", () => {
    const linux = { ...build, platform: "linux" };
    expect(updateMethod({ ...linux, appImage: "/home/maya/Lydie.AppImage" })).toBe("install");
    expect(updateMethod({ ...linux, packageType: "deb" })).toBe("download");
    // Started from a terminal that is itself an AppImage.
    expect(updateMethod({ ...linux, packageType: "deb", appImage: "/opt/Term.AppImage" })).toBe(
      "download",
    );
    expect(updateMethod(linux)).toBe("none");
  });

  test("a Flatpak never checks, though it carries the .deb's package type", () => {
    expect(updateMethod({ ...build, platform: "linux", packageType: "deb", flatpak: true })).toBe(
      "none",
    );
  });
});

describe("oldBlockMapPath", () => {
  const file = "Lydie-Setup-2.0.0-x64.exe.blockmap";

  test("a stable build's own release instead of the latest one", () => {
    expect(oldBlockMapPath(`/lydiehq/lydie/releases/latest/download/${file}`, "2.0.0")).toBe(
      `/lydiehq/lydie/releases/download/v2.0.0/${file}`,
    );
  });

  test("a release's own folder and other feeds stay", () => {
    const path = `/lydiehq/lydie/releases/download/v2.0.0/${file}`;
    expect(oldBlockMapPath(path, "2.0.0")).toBe(path);
    expect(oldBlockMapPath(`/${file}`, "2.0.0")).toBe(`/${file}`);
  });
});

describe("resolveGithubFeed", () => {
  const mac = { platform: "darwin", arch: "arm64" };
  const releases = "https://github.com/lydiehq/lydie/releases";

  // GitHub with these tags in its feed, of which `released` have their files published.
  function github(tags: string[], released: string[], requested: string[] = []) {
    return async (url: string) => {
      requested.push(url);
      if (url === `${releases}.atom`) return atom(...tags);
      return released.some((tag) => url === `${releases}/download/${tag}/alpha-mac.yml`)
        ? "version: x"
        : null;
    };
  }

  test("a prerelease reads its channel file from the newest release on its channel", async () => {
    const requested: string[] = [];
    const tags = ["v2.0.0", "v2.0.0-alpha.3", "v2.0.0-alpha.2"];
    const feed = await resolveGithubFeed(
      config,
      "2.0.0-alpha.1",
      mac,
      github(tags, tags, requested),
    );
    expect(requested).toEqual([
      `${releases}.atom`,
      `${releases}/download/v2.0.0-alpha.3/alpha-mac.yml`,
    ]);
    expect(feed).toEqual({
      url: "https://github.com/lydiehq/lydie/releases/download/v2.0.0-alpha.3",
      channel: "alpha",
      releaseUrl: "https://github.com/lydiehq/lydie/releases/tag/v2.0.0-alpha.3",
    });
  });

  test("a release reads latest-mac.yml of GitHub's latest release, without the feed", async () => {
    const feed = await resolveGithubFeed(config, "2.0.0", mac, async () => {
      throw new Error("not fetched");
    });
    expect(feed).toEqual({
      url: "https://github.com/lydiehq/lydie/releases/latest/download",
      channel: "latest",
      releaseUrl: "https://github.com/lydiehq/lydie/releases/latest",
    });
  });

  test("skips tags without a published release, which GitHub's feed lists too", async () => {
    const tags = ["v2.0.0-alpha.5", "v2.0.0-alpha.4", "v2.0.0-alpha.3"];
    const fetchText = github(tags, ["v2.0.0-alpha.3"]);
    const feed = await resolveGithubFeed(config, "2.0.0-alpha.2", mac, fetchText);
    expect(feed?.url).toBe(`${releases}/download/v2.0.0-alpha.3`);
    expect(await resolveGithubFeed(config, "2.0.0-alpha.3", mac, fetchText)).toBeNull();
    // The running version's own release is not published yet.
    expect(await resolveGithubFeed(config, "2.0.0-alpha.5", mac, fetchText)).toBeNull();
  });

  test("null when the channel has no published release", async () => {
    expect(await resolveGithubFeed(config, "2.0.0-alpha.1", mac, github([], []))).toBeNull();
  });

  test("a failed request is an error, not an absent release", async () => {
    const fetchText = async (url: string) => {
      if (url.endsWith(".atom")) return atom("v2.0.0-alpha.3");
      throw new Error("HTTP 503");
    };
    await expect(resolveGithubFeed(config, "2.0.0-alpha.1", mac, fetchText)).rejects.toThrow("503");
    await expect(resolveGithubFeed(config, "2.0.0-alpha.1", mac, async () => null)).rejects.toThrow(
      "404",
    );
  });

  test("needs a repository", async () => {
    await expect(
      resolveGithubFeed({ provider: "github" }, "2.0.0-alpha.1", mac, async () => atom()),
    ).rejects.toThrow("no GitHub repository");
  });
});
