export type UnsavedText = {
  // What is typed and not stored yet; null when there is nothing.
  get(): string | null;
  edit(text: string): void;
  // It needs no storing after all.
  drop(): void;
  // Stores it. False when that failed: it is unsaved again, unless something newer was typed.
  save(): Promise<boolean>;
};

// A field that stores what is typed as it goes. Text whose write fails is kept, and `onFailed` gets what
// to call for another try, also once the field is gone.
export function createUnsavedText(options: {
  write: (text: string) => Promise<unknown>;
  onFailed: (failure: { text: string; error: unknown; retry: () => void }) => void;
}): UnsavedText {
  let unsaved: string | null = null;
  const save = async (): Promise<boolean> => {
    const text = unsaved;
    unsaved = null;
    if (text === null) return true;
    try {
      await options.write(text);
      return true;
    } catch (error) {
      unsaved ??= text;
      options.onFailed({ text, error, retry: () => void save() });
      return false;
    }
  };
  return {
    get: () => unsaved,
    edit(text) {
      unsaved = text;
    },
    drop() {
      unsaved = null;
    },
    save,
  };
}
