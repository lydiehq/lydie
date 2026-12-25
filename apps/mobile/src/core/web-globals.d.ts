// Browser types that `@lydie/sync`'s source names and React Native's typings lack. The phone reaches
// none of the IndexedDB code, and the sync code looks for `document` before it uses it.
type IDBDatabase = any;
type IDBTransaction = any;
type IDBObjectStore = any;
type IDBValidKey = any;
type IDBKeyRange = any;
declare var indexedDB: {
  open(name: string, version?: number): any;
  deleteDatabase(name: string): any;
  databases?(): Promise<{ name?: string }[]>;
};
declare var IDBKeyRange: any;
declare var document: any;
declare var addEventListener: any;
declare var removeEventListener: any;

// Expo installs the static ones and polyfills.ts the method.
interface AbortSignal {
  throwIfAborted(): void;
}
declare namespace AbortSignal {
  function any(signals: AbortSignal[]): AbortSignal;
  function timeout(milliseconds: number): AbortSignal;
}
