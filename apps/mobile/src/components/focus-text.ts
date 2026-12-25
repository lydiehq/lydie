import { createContext } from "react";

// Puts the caret in the page's text, from above it: Return in the title.
export const FocusText = createContext<(() => void) | null>(null);
