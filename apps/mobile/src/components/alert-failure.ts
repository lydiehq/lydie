import { Alert } from "react-native";

export const alertFailure = (title: string) => (error: unknown) =>
  Alert.alert(title, error instanceof Error ? error.message : String(error));
