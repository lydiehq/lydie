import { Clipboard } from "react-native";

// React Native's own, which it warns it will drop one day: the only clipboard the app links.
export const copyText = (text: string) => Clipboard.setString(text);
