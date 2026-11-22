// The agents' carets, over the whole window: one per chat whose agent is at work. A bar in the
// agent's colour with its figure on top, wherever the agent's attention is (`caret.ts`), flying
// from the chat to the page it turns to and back when it is done.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  approach,
  bestPlace,
  followRate,
  isPresent,
  presentChats,
  RANK,
  subscribeCarets,
} from "./caret.ts";
import type { Presence } from "./caret.ts";
import { lookOf } from "./looks.tsx";

// How long the name shows after the caret appears or lands somewhere new.
const NAME_MS = 1800;
// How long a caret takes to leave once its agent is done.
const LEAVE_MS = 450;

export function AgentCarets() {
  const chats = useSyncExternalStore(subscribeCarets, presentChats, presentChats);
  // A caret whose agent has finished stays to fly home and fade.
  const [leaving, setLeaving] = useState<[string, Presence][]>([]);
  const shown = useRef<[string, Presence][]>([]);
  useEffect(() => {
    const gone = shown.current.filter(([id]) => !chats.some(([present]) => present === id));
    shown.current = chats;
    if (gone.length === 0) return;
    setLeaving((before) => [...before.filter(([id]) => !gone.some(([g]) => g === id)), ...gone]);
    const timer = setTimeout(
      () => setLeaving((before) => before.filter(([id]) => !gone.some(([g]) => g === id))),
      LEAVE_MS,
    );
    return () => clearTimeout(timer);
  }, [chats]);

  const all = [...chats, ...leaving.filter(([id]) => !chats.some(([present]) => present === id))];
  if (all.length === 0) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-30 motion-reduce:hidden">
      {all.map(([chatId, presence]) => (
        <Caret key={chatId} chatId={chatId} presence={presence} />
      ))}
    </div>
  );
}

function Caret({ chatId, presence }: { chatId: string; presence: Presence }) {
  const root = useRef<HTMLDivElement>(null);
  const figure = useRef<HTMLDivElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const look = lookOf(presence.agentId);

  useEffect(() => {
    let frame = 0;
    let last = performance.now();
    // Where it is; null until it has been somewhere.
    let at: { x: number; y: number; height: number } | null = null;
    let spot = "";
    let named = performance.now();
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const node = root.current;
      if (!node) return;
      const seconds = Math.min(0.05, (now - last) / 1000);
      last = now;
      const place = bestPlace(chatId);
      const here = isPresent(chatId);
      if (!place) {
        // Nowhere to be (its chat and pages are all hidden): it waits unseen.
        node.style.opacity = "0";
        return;
      }
      if (!at) at = { x: place.x, y: place.y + 6, height: place.height };
      if (place.key !== spot) {
        spot = place.key;
        named = now;
      }
      const far = Math.hypot(place.x - at.x, place.y - at.y);
      const rate = followRate(far);
      const before = at.x;
      at = {
        x: approach(at.x, place.x, seconds, rate),
        y: approach(at.y, place.y, seconds, rate),
        height: approach(at.height, place.height, seconds, 18),
      };
      node.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px)`;
      node.style.height = `${at.height.toFixed(1)}px`;
      node.style.opacity = here ? "1" : "0";
      // It leans into a flight, and stands straight where it works.
      const speed = seconds > 0 ? (at.x - before) / seconds : 0;
      const lean = far > 40 ? Math.max(-14, Math.min(14, speed * 0.02)) : 0;
      if (figure.current) {
        figure.current.style.transform = `rotate(${lean.toFixed(1)}deg)`;
        if (place.rank === RANK.writing) figure.current.dataset.writing = "";
        else delete figure.current.dataset.writing;
      }
      if (name.current) name.current.style.opacity = now - named < NAME_MS ? "1" : "0";
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [chatId]);

  return (
    <div
      ref={root}
      data-testid="agent-caret"
      data-agent={presence.agentId}
      className="absolute top-0 left-0 w-0.5 rounded-full opacity-0 transition-opacity duration-300"
      style={{ backgroundColor: look.color, color: look.color }}
    >
      <div
        ref={figure}
        className="lydie-caret-figure absolute bottom-full left-1/2 mb-px origin-bottom -translate-x-1/2"
      >
        {look.figure}
      </div>
      <span
        ref={name}
        className="absolute bottom-full left-3.5 mb-0.5 rounded-sm px-1 py-px text-[0.6875rem] leading-tight font-medium whitespace-nowrap text-white opacity-0 transition-opacity duration-300"
        style={{ backgroundColor: look.color }}
      >
        {presence.name}
      </span>
    </div>
  );
}
