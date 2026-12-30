export type Link = { send(bytes: Uint8Array): void; close(): void };
export type Handlers = { message(bytes: Uint8Array): void; close(): void };
// Opens a connection to the relay; the client sends through the returned link.
export type Transport = (handlers: Handlers) => Link;

export type Meter = {
  up: number;
  down: number;
  messagesUp: number;
  messagesDown: number;
  // Every message as it crossed, when asked for.
  frames?: Uint8Array[];
};

export function meter(frames = false): Meter {
  return { up: 0, down: 0, messagesUp: 0, messagesDown: 0, frames: frames ? [] : undefined };
}

export function webSocket(url: string, counts?: Meter): Transport {
  return (handlers) => {
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const queue: Uint8Array<ArrayBuffer>[] = [];
    ws.onopen = () => {
      for (const bytes of queue.splice(0)) ws.send(bytes);
    };
    ws.onmessage = (event) => {
      const bytes = new Uint8Array(event.data as ArrayBuffer);
      if (counts) {
        counts.down += bytes.byteLength;
        counts.messagesDown++;
        counts.frames?.push(bytes);
      }
      handlers.message(bytes);
    };
    ws.onclose = () => handlers.close();
    return {
      send(bytes) {
        const own = bytes.slice();
        if (counts) {
          counts.up += own.byteLength;
          counts.messagesUp++;
          counts.frames?.push(own);
        }
        if (ws.readyState === WebSocket.OPEN) ws.send(own);
        else queue.push(own);
      },
      close: () => ws.close(),
    };
  };
}
