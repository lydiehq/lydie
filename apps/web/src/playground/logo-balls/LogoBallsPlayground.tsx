import { useApp } from "@lydie/plugin-api";
import { Button } from "@lydie/plugin-api/ui";
import { CUT_COLORS } from "@lydie/ui";
import { useEffect, useRef, useState } from "react";

import type { MarkBallShape } from "./mark-ball.ts";
import { createBallsScene, MAX_BALLS } from "./scene.ts";
import type { BallsScene } from "./scene.ts";

const STORAGE_KEY = "logoBalls";

const PALETTES = [
  { id: "avatars", name: "Avatar colours" },
  { id: "green", name: "Brand green" },
  { id: "ink", name: "Ink" },
] as const;

// How the flat mark becomes a solid (`mark-ball.ts`).
const SHAPES: { id: MarkBallShape; name: string }[] = [
  { id: "band", name: "Band cut" },
  { id: "slab", name: "Loader's slab" },
];

type Palette = (typeof PALETTES)[number]["id"];
type Settings = { count: number; palette: Palette; shape: MarkBallShape };

const DEFAULTS: Settings = { count: 120, palette: "avatars", shape: "band" };

// "Ink" is the page's text colour, so it follows the theme.
function colorsFor(palette: Palette, canvas: HTMLCanvasElement): string[] {
  if (palette === "green") return ["#4c9e80"];
  if (palette === "ink") return [getComputedStyle(canvas.parentElement ?? canvas).color];
  return CUT_COLORS;
}

export function LogoBallsPlayground() {
  const app = useApp();
  const [settings, setSettings] = useState<Settings>(() => ({
    ...DEFAULTS,
    ...app.storage.get<Partial<Settings>>(STORAGE_KEY),
  }));
  const [failed, setFailed] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<BallsScene | null>(null);
  const settingsRef = useRef(settings);

  const update = (patch: Partial<Settings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    settingsRef.current = next;
    app.storage.set(STORAGE_KEY, next);
    const canvas = canvasRef.current;
    sceneRef.current?.setCount(next.count);
    if (canvas && patch.palette) sceneRef.current?.setColors(colorsFor(next.palette, canvas));
    if (patch.shape) sceneRef.current?.setShape(next.shape);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let gone = false;
    const { count, palette, shape } = settingsRef.current;
    createBallsScene(canvas, { count, shape, colors: colorsFor(palette, canvas) }).then(
      (scene) => {
        if (gone) {
          scene.dispose();
          return;
        }
        // Whatever changed while the physics engine was loading.
        const now = settingsRef.current;
        scene.setCount(now.count);
        scene.setColors(colorsFor(now.palette, canvas));
        scene.setShape(now.shape);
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
      <header className="flex shrink-0 flex-wrap items-center gap-x-8 gap-y-3 px-8 pt-6 pb-2">
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-medium text-gray-900">Logo balls</h1>
          <p className="text-sm text-gray-500">
            The mark as a solid ball, cut by its own band or by the loader&apos;s flat slab. Drag a
            ball to throw it, drag the background to look around.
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
        <fieldset className="flex items-center gap-1" aria-label="Shape">
          {SHAPES.map((shape) => (
            <Button
              key={shape.id}
              size="xs"
              variant="ghost"
              data-current={settings.shape === shape.id || undefined}
              onPress={() => update({ shape: shape.id })}
            >
              {shape.name}
            </Button>
          ))}
        </fieldset>
        <fieldset className="flex items-center gap-1" aria-label="Colours">
          {PALETTES.map((palette) => (
            <Button
              key={palette.id}
              size="xs"
              variant="ghost"
              data-current={settings.palette === palette.id || undefined}
              onPress={() => update({ palette: palette.id })}
            >
              {palette.name}
            </Button>
          ))}
        </fieldset>
        <div className="flex items-center gap-2">
          <Button size="xs" onPress={() => sceneRef.current?.drop()}>
            Drop again
          </Button>
          <Button size="xs" onPress={() => sceneRef.current?.shake()}>
            Shake
          </Button>
        </div>
      </header>
      {/* The text colour here is what "Ink" balls and the box's edges take. */}
      <div className="relative min-h-0 grow text-gray-900">
        <canvas
          ref={canvasRef}
          aria-label="Lydie marks falling into a box"
          className="absolute inset-0 size-full touch-none text-gray-400"
        />
        {failed && (
          <p role="alert" className="absolute inset-x-0 top-10 text-center text-sm text-gray-500">
            Could not start the scene: {failed}
          </p>
        )}
      </div>
    </div>
  );
}
