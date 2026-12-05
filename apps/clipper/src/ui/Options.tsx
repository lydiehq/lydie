// The settings page: the workspaces the clipper saves to, "Connect to Lydie" (OAuth, through the
// background), the desktop app's folders, and other ways to connect: another server (development,
// self-hosting) or a clipper key from Settings → Agents & API.
import { decodeClipperKey } from "@lydie/contract";
import {
  Button,
  Disclosure,
  DisclosureHeader,
  DisclosurePanel,
  LinkButton,
  TextField,
} from "@lydie/ui";
import { useEffect, useState } from "react";

import { requestConnect } from "../auth/messages.ts";
import { normaliseApiUrl } from "../connection.ts";
import type { Connection } from "../connections.ts";
import {
  connectionLabel,
  DEFAULT_API,
  fromKey,
  loadConnections,
  originPattern,
  removeConnection,
  saveConnection,
  serverSetting,
  setServerSetting,
} from "../connections.ts";
import { cloudDetail, ON_THIS_COMPUTER } from "../destinations.ts";
import { nativeClient, nativeStatus, requestNativePermission } from "../native/client.ts";
import type { NativeStatus } from "../native/client.ts";
import { folderNote } from "./SaveTo.tsx";

type Message = { error: boolean; text: string };

// The browser's permission to reach a server's API. Lydie Cloud's is in the manifest; asking for
// another needs the click that started it, so this runs before anything is awaited.
function reach(apiUrl: string): Promise<boolean> {
  return chrome.permissions.request({ origins: [originPattern(apiUrl)] });
}

// Gives back the permission for a server no connection uses any more.
async function release(apiUrl: string, remaining: readonly Connection[]): Promise<void> {
  const origin = originPattern(apiUrl);
  if (origin === originPattern(DEFAULT_API)) return;
  if (remaining.some((c) => originPattern(c.apiUrl) === origin)) return;
  await chrome.permissions.remove({ origins: [origin] }).catch(() => false);
}

function validServer(value: string): boolean {
  try {
    return /^https?:$/.test(new URL(normaliseApiUrl(value)).protocol);
  } catch {
    return false;
  }
}

export function Options() {
  const [connections, setConnections] = useState<Connection[] | undefined>(undefined);
  const [server, setServer] = useState(DEFAULT_API);
  const [key, setKey] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  useEffect(() => {
    const refresh = () => void loadConnections().then(setConnections);
    refresh();
    void serverSetting().then(setServer);
    chrome.storage.onChanged.addListener(refresh);
    return () => chrome.storage.onChanged.removeListener(refresh);
  }, []);

  const connect = (apiUrl: string) => {
    if (!validServer(apiUrl)) {
      setMessage({ error: true, text: "That isn’t a server address." });
      return;
    }
    const value = normaliseApiUrl(apiUrl);
    setConnecting(true);
    setMessage(null);
    void reach(value)
      .then(async (granted) => {
        if (!granted) {
          setMessage({ error: true, text: "The clipper needs permission to reach that server." });
          return;
        }
        await setServerSetting(value);
        const reply = await requestConnect({
          apiUrl: value,
          chooseWorkspace: (connections?.length ?? 0) > 0,
        });
        if (reply.ok) {
          setMessage({
            error: false,
            text: `Connected to ${reply.workspace}. Clips go to its inbox.`,
          });
        } else if (reply.reason !== "cancelled") {
          setMessage({ error: true, text: reply.message });
        }
      })
      .finally(() => setConnecting(false));
  };

  const connectWithKey = () => {
    const decoded = decodeClipperKey(key);
    if (!decoded) {
      setMessage({ error: true, text: "That is not a clipper key. Copy it again from Lydie." });
      return;
    }
    void reach(decoded.apiUrl).then(async (granted) => {
      if (!granted) {
        setMessage({ error: true, text: "The clipper needs permission to reach Lydie to save." });
        return;
      }
      await saveConnection(fromKey(decoded));
      setKey("");
      setMessage({ error: false, text: "Connected. Clips go to your inbox." });
    });
  };

  const disconnect = (connection: Connection) =>
    void removeConnection(connection.id).then(async () => {
      const remaining = await loadConnections();
      await release(connection.apiUrl, remaining);
      setMessage(null);
    });

  const any = (connections?.length ?? 0) > 0;

  return (
    <main className="mx-auto flex max-w-lg flex-col gap-6 px-6 py-10">
      <header className="flex flex-col gap-1">
        <h1 className="text-lg font-medium text-gray-900">Lydie Clipper</h1>
        <p className="text-sm text-gray-600">
          Saves the page you’re reading, a selection, a recipe or a video to your Lydie inbox as
          Markdown.
        </p>
      </header>

      {any && (
        <section aria-label="Connected workspaces" className="flex flex-col gap-1">
          <h2 className="text-xs font-medium text-gray-500">Saves to</h2>
          <ul className="flex flex-col divide-y divide-gray-950/5 rounded-lg bg-gray-950/4">
            {connections!.map((connection) => (
              <li key={connection.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm text-gray-900">{connectionLabel(connection)}</p>
                  <p className="truncate text-xs text-gray-500">
                    {cloudDetail(connection)}
                    {connection.auth.kind === "key" ? " · clipper key" : ""}
                  </p>
                </div>
                <Button size="sm" variant="ghost" onPress={() => disconnect(connection)}>
                  Disconnect
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex flex-col items-start gap-2">
        <Button
          size="sm"
          variant={any ? "secondary" : "primary"}
          isPending={connecting}
          onPress={() => connect(server)}
        >
          {any ? "Connect another workspace" : "Connect to Lydie"}
        </Button>
        {!any && (
          <p className="text-xs text-gray-500">
            Sign in and pick a workspace. The clipper can add to its inbox and nothing else.
          </p>
        )}
      </div>

      {message && (
        <p
          role={message.error ? "alert" : "status"}
          className={message.error ? "text-sm text-red-600" : "text-sm text-green-700"}
        >
          {message.text}
        </p>
      )}

      <Folders />

      <Disclosure className="border-none">
        <DisclosureHeader className="-mx-2 text-sm font-medium text-gray-700">
          Other ways to connect
        </DisclosureHeader>
        <DisclosurePanel>
          <div className="flex flex-col gap-6 pt-2">
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                connect(server);
              }}
            >
              <TextField
                label="Lydie server"
                description="The API of a self-hosted Lydie, or a development one."
                size="sm"
                value={server}
                onChange={setServer}
              />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                className="self-start"
                isDisabled={!validServer(server) || connecting}
              >
                Connect to this server
              </Button>
            </form>
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                connectWithKey();
              }}
            >
              <TextField
                label="Clipper key"
                description="In Lydie, open Settings → Agents & API and create a token with “Add to the inbox only”."
                placeholder="lydie-clip:…"
                value={key}
                onChange={setKey}
                size="sm"
              />
              <Button
                type="submit"
                size="sm"
                variant="secondary"
                className="self-start"
                isDisabled={!key.trim()}
              >
                Connect with the key
              </Button>
            </form>
          </div>
        </DisclosurePanel>
      </Disclosure>
    </main>
  );
}

// The desktop app's folders: what the popup offers besides cloud workspaces.
function Folders() {
  const [status, setStatus] = useState<NativeStatus | null>(null);

  // One question, then the connection is let go: an open port keeps the relay running.
  const look = () =>
    void nativeStatus().then((next) => {
      setStatus(next);
      nativeClient().close();
    });

  useEffect(look, []);

  const allow = () =>
    void requestNativePermission().then((granted) => {
      if (!granted) return;
      // Chrome adds the API to open pages once granted; a browser that does not needs a reload.
      if (!chrome.runtime.connectNative) location.reload();
      else look();
    });

  const stop = () =>
    void chrome.permissions.remove({ permissions: ["nativeMessaging"] }).then(look);

  return (
    <section aria-labelledby="folders" className="flex flex-col gap-2">
      <h2 id="folders" className="text-xs font-medium text-gray-500">
        Folders {ON_THIS_COMPUTER}
      </h2>
      {status === null ? (
        <p className="text-sm text-gray-500">Asking Lydie…</p>
      ) : status.kind === "no-permission" ? (
        <>
          <p className="text-sm text-gray-600">
            With the Lydie app, the clipper can save to the folders you open in it.
          </p>
          <Button size="sm" variant="secondary" className="self-start" onPress={allow}>
            Use with the Lydie app
          </Button>
        </>
      ) : status.kind === "no-app" ? (
        <>
          <p className="text-sm text-gray-600">Lydie isn’t installed {ON_THIS_COMPUTER}.</p>
          <div className="flex items-center gap-2">
            <LinkButton
              size="sm"
              variant="secondary"
              href="https://lydie.co/download"
              target="_blank"
            >
              Get the Lydie app
            </LinkButton>
            <Button size="sm" variant="ghost" onPress={look}>
              Check again
            </Button>
          </div>
        </>
      ) : status.kind === "ready" ? (
        status.folders.length > 0 ? (
          <>
            <ul className="flex flex-col divide-y divide-gray-950/5 rounded-lg bg-gray-950/4">
              {status.folders.map((folder) => (
                <li key={folder.id} className="flex min-w-0 flex-col px-3 py-2">
                  <p className="truncate text-sm text-gray-900">{folder.name}</p>
                  <p className="truncate text-xs text-gray-500">{folder.path}</p>
                </li>
              ))}
            </ul>
            <p className="text-xs text-gray-500">
              {status.running
                ? "The folders open in Lydie, and the ones you opened recently."
                : "Lydie isn’t open. It starts in the background when you save to one of these."}
            </p>
          </>
        ) : (
          <p className="text-sm text-gray-600">Open a folder in Lydie and it shows here.</p>
        )
      ) : (
        <p className="text-sm text-gray-600">{folderNote(status, null)}</p>
      )}
      {status && status.kind !== "no-permission" && status.kind !== "no-app" && (
        <Button size="sm" variant="ghost" className="-ml-2 self-start" onPress={stop}>
          Stop using the Lydie app
        </Button>
      )}
    </section>
  );
}
