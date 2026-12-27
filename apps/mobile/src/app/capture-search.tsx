import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import type { SearchBarCommands } from "react-native-screens";

import { alertFailure } from "@/components/alert-failure";
import { SearchResults } from "@/components/SearchResults";
import { useOpenPage } from "@/components/use-open-page";
import { newPageInSection } from "@/core/page-actions";
import { useCore } from "@/core/react";

// The system shows the field with the screen; before that a focus is lost.
const SHOWN_MS = 350;

export default function CaptureSearchScreen() {
  const core = useCore();
  const { prepare, open } = useOpenPage();
  const [text, setText] = useState("");
  const field = useRef<SearchBarCommands>(null);

  useEffect(() => {
    SplashScreen.hide();
    const timer = setTimeout(() => field.current?.focus(), SHOWN_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <>
      <Stack.Screen options={{ title: "Search" }} />
      <Stack.SearchBar
        ref={field}
        autoFocus
        placeholder="Search"
        hideWhenScrolling={false}
        obscureBackground={false}
        onChangeText={(event) => setText(event.nativeEvent.text.trim())}
        onCancelButtonPress={() => setText("")}
      />
      <SearchResults
        text={text}
        onPrepare={prepare}
        onOpen={open}
        onCreate={(title) =>
          void newPageInSection(core, null, title).then(
            (id) => open(id, { isNew: true }),
            alertFailure("Could not make a page"),
          )
        }
      />
    </>
  );
}
