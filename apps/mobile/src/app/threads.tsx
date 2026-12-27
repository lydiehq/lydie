import { Stack, useLocalSearchParams } from "expo-router";

import { CommentsSheet } from "@/components/threads/CommentsSheet";

export default function ThreadsScreen() {
  const {
    page,
    thread,
    new: isNew,
  } = useLocalSearchParams<{
    page: string;
    thread?: string;
    new?: string;
  }>();
  return (
    <>
      <Stack.Screen options={{ title: "Comments" }} />
      <CommentsSheet documentId={page} thread={thread ?? null} isNew={isNew === "1"} />
    </>
  );
}
