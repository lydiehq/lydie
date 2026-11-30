import { useApp } from "@lydie/plugin-api";
import { Button } from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";

import { createBallsScene, MAX_BALLS } from "./scene.ts";
import type { BallsScene } from "./scene.ts";

const STORAGE_KEY = "logoBalls";

type Settings = { count: number };

const DEFAULTS: Settings = { count: 110 };

export function LogoBallsPlayground() {
  const app = useApp();
  const [settings, setSettings] = useState<Settings>(() => ({
    ...DEFAULTS,
    count: app.storage.get<Partial<Settings>>(STORAGE_KEY)?.count ?? DEFAULTS.count,
  }));
  const [failed, setFailed] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<BallsScene | null>(null);
  const settingsRef = useRef(settings);

  const update = (next: Settings) => {
    setSettings(next);
    settingsRef.current = next;
    app.storage.set(STORAGE_KEY, next);
    sceneRef.current?.setCount(next.count);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let gone = false;
    createBallsScene(canvas, { count: settingsRef.current.count }).then(
      (scene) => {
        if (gone) {
          scene.dispose();
          return;
        }
        // Whatever changed while the physics engine was loading.
        scene.setCount(settingsRef.current.count);
        sceneRef.current = scene;
      },
      (error: unknown) => setFailed(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      gone = true;
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, []);

  return (
    <div className="flex min-h-0 grow flex-col" data-testid="logo-balls-playground">
      <header className="flex shrink-0 flex-wrap items-center gap-x-8 gap-y-3 px-8 pt-6 pb-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-medium text-gray-900">Logo balls</h1>
          <p className="text-sm text-gray-500">
            The loader&apos;s mark, many times over: flat to look at, tumbling like balls. Drag one
            to throw it.
          </p>
        </div>
        <label className="flex items-center gap-3 text-sm text-gray-600">
          Balls
          <input
            type="range"
            min={1}
            max={MAX_BALLS}
            step={1}
            value={settings.count}
            onChange={(event) => update({ count: Number(event.target.value) })}
            className="w-36 accent-gray-800"
          />
          <span className="w-8 font-mono text-xs text-gray-500 tabular-nums">{settings.count}</span>
        </label>
        <div className="flex items-center gap-2">
          <Button size="xs" onPress={() => sceneRef.current?.drop()}>
            Drop again
          </Button>
          <Button size="xs" onPress={() => sceneRef.current?.shake()}>
            Shake
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 grow items-center justify-center px-8 pb-8">
        {/* Literal colours on purpose: the app icon's green tile and its white mark, in both
            themes. The canvas's text colour is what the balls are painted in. */}
        <div className="relative aspect-[4/3] max-h-full w-full max-w-[880px] overflow-hidden rounded-3xl bg-[#4c9e80]">
          <canvas
            ref={canvasRef}
            aria-label="Lydie marks falling into a box"
            className="absolute inset-0 size-full touch-none text-[#fff]"
          />
          {failed && (
            <p role="alert" className="absolute inset-x-0 top-10 text-center text-sm text-[#fff]">
              Could not start the scene: {failed}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
