// The settings page: connect the clipper with a clipper key (from Settings → Agents & API in
// Lydie), or with the API address, workspace id and a capture-only token typed in separately.
import { decodeClipperKey } from "@lydie/contract";
import { Button, Disclosure, DisclosureHeader, DisclosurePanel, TextField } from "@lydie/ui";
import { useEffect, useState } from "react";

import type { Connection } from "../connection.ts";
import { validConnection } from "../connection.ts";
import { clearConnection, loadConnection, saveConnection } from "../storage.ts";

const HOSTED_API = "https://api.lydie.co";

type Message = { error: boolean; text: string };

export function Options() {
  const [current, setCurrent] = useState<Connection | null | undefined>(undefined);
  const [key, setKey] = useState("");
  const [manual, setManual] = useState<Connection>({
    apiUrl: HOSTED_API,
    workspaceId: "",
    token: "",
  });
  const [message, setMessage] = useState<Message | null>(null);

  useEffect(() => {
    void loadConnection().then(setCurrent);
  }, []);

  const connect = (connection: Connection | null) => {
    if (!connection || !validConnection(connection)) {
      setMessage({ error: true, text: "That is not a clipper key. Copy it again from Lydie." });
      return;
    }
    void saveConnection(connection).then((saved) => {
      if (!saved) {
        setMessage({ error: true, text: "The clipper needs permission to reach Lydie to save." });
        return;
      }
      setCurrent(connection);
      setKey("");
      setMessage({ error: false, text: "Connected. Clips go to your inbox." });
    });
  };

  return (
    <main className="mx-auto flex max-w-lg flex-col gap-6 px-6 py-10">
      <header className="flex flex-col gap-1">
        <h1 className="text-lg font-medium text-gray-900">Lydie Clipper</h1>
        <p className="text-sm text-gray-600">
          Saves the page you’re reading, a selection or a recipe to your Lydie inbox as Markdown.
        </p>
      </header>

      {current && (
        <section
          aria-label="Connection"
          className="flex items-center justify-between gap-3 rounded-lg bg-gray-950/4 px-3 py-2 text-sm"
        >
          <span className="min-w-0 truncate text-gray-800">
            Connected to {new URL(current.apiUrl).host}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onPress={() =>
              void clearConnection().then(() => {
                setCurrent(null);
                setMessage(null);
              })
            }
          >
            Disconnect
          </Button>
        </section>
      )}

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          connect(decodeClipperKey(key));
        }}
      >
        <TextField
          label="Clipper key"
          description="In Lydie, open Settings → Agents & API and create a token with “Add to the inbox only”. It can add to your inbox and nothing else."
          placeholder="lydie-clip:…"
          value={key}
          onChange={setKey}
          size="sm"
        />
        <Button type="submit" size="sm" className="self-start" isDisabled={!key.trim()}>
          {current ? "Replace key" : "Connect"}
        </Button>
      </form>

      <Disclosure>
        <DisclosureHeader>Enter the details yourself</DisclosureHeader>
        <DisclosurePanel>
          <form
            className="flex flex-col gap-3 pt-2"
            onSubmit={(event) => {
              event.preventDefault();
              connect(manual);
            }}
          >
            <TextField
              label="API address"
              size="sm"
              value={manual.apiUrl}
              onChange={(apiUrl) => setManual({ ...manual, apiUrl })}
            />
            <TextField
              label="Workspace id"
              size="sm"
              value={manual.workspaceId}
              onChange={(workspaceId) => setManual({ ...manual, workspaceId })}
            />
            <TextField
              label="Token"
              type="password"
              size="sm"
              value={manual.token}
              onChange={(token) => setManual({ ...manual, token })}
            />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              className="self-start"
              isDisabled={!validConnection(manual)}
            >
              Connect
            </Button>
          </form>
        </DisclosurePanel>
      </Disclosure>

      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={message.error ? "text-sm text-red-600" : "text-sm text-green-700"}
        >
          {message.text}
        </p>
      )}
    </main>
  );
}
