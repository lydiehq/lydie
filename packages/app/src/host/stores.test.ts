import { describe, expect, it } from "bun:test";

import {
  createDeviceStorage,
  createMemoryStorage,
  DISABLED_PLUGINS_KEY,
  ENABLED_PLUGINS_KEY,
  pluginEnabled,
  setPluginEnabled,
} from "./stores.ts";

describe("which plugins run on this device", () => {
  it("a plugin is on until it is turned off", () => {
    const storage = createMemoryStorage();
    const plugin = { id: "outline" };
    expect(pluginEnabled(storage, plugin)).toBe(true);
    setPluginEnabled(storage, plugin, false);
    expect(pluginEnabled(storage, plugin)).toBe(false);
    expect(storage.get(DISABLED_PLUGINS_KEY)).toEqual(["outline"]);
    setPluginEnabled(storage, plugin, true);
    expect(pluginEnabled(storage, plugin)).toBe(true);
    expect(storage.get(DISABLED_PLUGINS_KEY)).toEqual([]);
  });

  it("an opt-in plugin is off until it is turned on", () => {
    const storage = createMemoryStorage();
    const plugin = { id: "vim", optIn: true };
    expect(pluginEnabled(storage, plugin)).toBe(false);
    setPluginEnabled(storage, plugin, true);
    expect(pluginEnabled(storage, plugin)).toBe(true);
    expect(storage.get(ENABLED_PLUGINS_KEY)).toEqual(["vim"]);
    expect(storage.get(DISABLED_PLUGINS_KEY)).toBeNull();
    setPluginEnabled(storage, plugin, false);
    expect(pluginEnabled(storage, plugin)).toBe(false);
  });

  it("an essential plugin is always on", () => {
    const storage = createMemoryStorage();
    const plugin = { id: "settings", essential: true };
    setPluginEnabled(storage, plugin, false);
    expect(pluginEnabled(storage, plugin)).toBe(true);
  });
});

describe("device storage", () => {
  it("device storage hears the browser's storage events for its own keys", () => {
    const storage = createDeviceStorage("test:");
    const heard: string[] = [];
    const off = storage.subscribe!((key) => heard.push(key));
    for (const key of ["test:theme", "other:theme"]) {
      window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
    }
    off();
    window.dispatchEvent(
      new StorageEvent("storage", { key: "test:keymap", storageArea: localStorage }),
    );
    expect(heard).toEqual(["theme"]);
  });
});
