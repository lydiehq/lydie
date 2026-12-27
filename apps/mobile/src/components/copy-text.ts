import { setStringAsync } from "expo-clipboard";

export const copyText = (text: string): Promise<boolean> => setStringAsync(text);
