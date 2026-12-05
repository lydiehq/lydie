// Small observable stores used by the host. Each fits useSyncExternalStore.

export type Store<T> = {
  get: () => T;
  set: (next: T | ((previous: T) => T)) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      const resolved = typeof next === "function" ? (next as (p: T) => T)(value) : next;
      if (Object.is(resolved, value)) return;
      value = resolved;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Per-device list of plugin ids turned off in Settings → Plugins (read by `startApp`).
export const DISABLED_PLUGINS_KEY = "plugins.disabled";
// The same for `optIn` plugins, which are off until turned on: the ids turned on.
export const ENABLED_PLUGINS_KEY = "plugins.enabled";

type Toggled = { id: string; essential?: boolean; optIn?: boolean };

// Whether a plugin runs on this device.
export function pluginEnabled(storage: DeviceStorage, plugin: Toggled): boolean {
  if (plugin.essential) return true;
  if (plugin.optIn) return (storage.get<string[]>(ENABLED_PLUGINS_KEY) ?? []).includes(plugin.id);
  return !(storage.get<string[]>(DISABLED_PLUGINS_KEY) ?? []).includes(plugin.id);
}

export function setPluginEnabled(storage: DeviceStorage, plugin: Toggled, enabled: boolean): void {
  const key = plugin.optIn ? ENABLED_PLUGINS_KEY : DISABLED_PLUGINS_KEY;
  const ids = new Set(storage.get<string[]>(key) ?? []);
  // One list holds what is on, the other what is off.
  if (enabled === Boolean(plugin.optIn)) ids.add(plugin.id);
  else ids.delete(plugin.id);
  storage.set(key, [...ids]);
}

// Where `app.storage` keeps plugins' keys.
export const PLUGIN_STORAGE_PREFIX = "plugin:";

// Per-device key/value storage (localStorage in a browser or Electron renderer; memory elsewhere).
export type DeviceStorage = {
  get<T>(key: string): T | null;
  set(key: string, value: unknown): void;
  // Every key that has a value.
  keys?(): string[];
  // Keys another window of this device changed (another tab, another desktop window).
  subscribe?(listener: (key: string) => void): () => void;
};

export function createDeviceStorage(prefix = "lydie:"): DeviceStorage {
  const backing = (globalThis as { localStorage?: Storage }).localStorage;
  const memory = new Map<string, string>();
  const read = (key: string) =>
    backing ? backing.getItem(prefix + key) : (memory.get(key) ?? null);
  return {
    get<T>(key: string): T | null {
      const raw = read(key);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
    set(key, value) {
      const raw = JSON.stringify(value);
      try {
        if (backing) {
          if (value === null || value === undefined) backing.removeItem(prefix + key);
          else backing.setItem(prefix + key, raw);
        } else memory.set(key, raw);
      } catch {
        // Storage full or blocked: preferences are best-effort.
      }
    },
    keys() {
      if (!backing) return [...memory.keys()];
      const keys: string[] = [];
      for (let i = 0; i < backing.length; i++) {
        const key = backing.key(i);
        if (key?.startsWith(prefix)) keys.push(key.slice(prefix.length));
      }
      return keys;
    },
    subscribe(listener) {
      const target = globalThis as Partial<
        Pick<Window, "addEventListener" | "removeEventListener">
      >;
      if (!backing || !target.addEventListener || !target.removeEventListener) return () => {};
      // Fired in every other window of the origin, never in the one that wrote.
      const onStorage = (event: StorageEvent) => {
        if (event.storageArea === backing && event.key?.startsWith(prefix)) {
          listener(event.key.slice(prefix.length));
        }
      };
      target.addEventListener("storage", onStorage);
      return () => target.removeEventListener!("storage", onStorage);
    },
  };
}

export function createMemoryStorage(): DeviceStorage {
  const memory = new Map<string, unknown>();
  return {
    get: <T>(key: string) => (memory.has(key) ? (structuredClone(memory.get(key)) as T) : null),
    set: (key, value) => {
      if (value === null || value === undefined) memory.delete(key);
      else memory.set(key, structuredClone(value));
    },
    keys: () => [...memory.keys()],
  };
}
