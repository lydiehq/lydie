import RAPIER from "@dimforge/rapier3d-compat";
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  OrthographicCamera,
  Quaternion,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";

import { markBallMesh } from "./mark-ball.ts";

// The falling marks. Flat to look at: each is the mark's solid ball (`mark-ball.ts`) drawn in one
// colour with no light, always facing the viewer, so every one is the mark. They move in the
// plane only and turn only within it, as they roll and knock each other.

export const MAX_BALLS = 180;

// The box, in ball diameters: what the canvas shows, open at the top.
const WIDTH = 16;
const HEIGHT = 12;
const RADIUS = 0.5;
const POUR_PER_SECOND = 40;
const STEP = 1 / 60;
export type BallsScene = {
  setCount: (count: number) => void;
  drop: () => void;
  shake: () => void;
  dispose: () => void;
};

type Ball = { body: RAPIER.RigidBody };

// Any CSS colour (oklch included) as three.js understands it.
function cssColor(value: string): Color {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return new Color(1, 1, 1);
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB((r ?? 255) / 255, (g ?? 255) / 255, (b ?? 255) / 255, SRGBColorSpace);
}

export async function createBallsScene(
  canvas: HTMLCanvasElement,
  initial: { count: number },
): Promise<BallsScene> {
  await RAPIER.init();

  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new Scene();
  const camera = new OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT, 0, -10, 10);

  const mesh = markBallMesh();
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  // No light and no depth: balls never overlap, and one colour hides which part is in front.
  const material = new MeshBasicMaterial({
    // The canvas's text colour, so the page decides it.
    color: cssColor(getComputedStyle(canvas).color),
    depthTest: false,
    depthWrite: false,
  });
  const instances = new InstancedMesh(geometry, material, MAX_BALLS);
  instances.frustumCulled = false;
  instances.count = 0;
  scene.add(instances);

  const world = new RAPIER.World({ x: 0, y: -24, z: 0 });
  world.timestep = STEP;
  const wall = ([hx, hy, hz]: [number, number, number], [x, y, z]: [number, number, number]) =>
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.6),
    );
  const T = 1;
  const TALL = HEIGHT * 3;
  wall([WIDTH / 2 + T, T, 2], [0, -T, 0]);
  wall([T, TALL, 2], [-WIDTH / 2 - T, TALL, 0]);
  wall([T, TALL, 2], [WIDTH / 2 + T, TALL, 0]);

  const balls: Ball[] = [];
  let wanted = Math.min(MAX_BALLS, initial.count);
  let pour = 0;

  const spin = () => (Math.random() - 0.5) * 12;
  const turned = (angle: number) => ({
    x: 0,
    y: 0,
    z: Math.sin(angle / 2),
    w: Math.cos(angle / 2),
  });
  const release = (body: RAPIER.RigidBody) => {
    body.setTranslation(
      {
        x: (Math.random() - 0.5) * (WIDTH - 2.4 * RADIUS),
        y: HEIGHT + 1 + Math.random() * 4,
        z: 0,
      },
      true,
    );
    body.setRotation(turned(Math.random() * Math.PI * 2), true);
    body.setLinvel({ x: 0, y: -4, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: spin() }, true);
  };
  const add = () => {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .enabledTranslations(true, true, false)
        .enabledRotations(false, false, true)
        .setLinearDamping(0.05)
        .setAngularDamping(0.3),
    );
    world.createCollider(
      RAPIER.ColliderDesc.ball(RADIUS).setRestitution(0.35).setFriction(0.6),
      body,
    );
    balls.push({ body });
    release(body);
  };

  // Grabbing: the ball follows the pointer by its velocity, so it still pushes the others and
  // keeps its speed when let go.
  const dragTo = { x: 0, y: 0 };
  let grabbed: Ball | null = null;
  const aim = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    dragTo.x = ((event.clientX - rect.left) / rect.width - 0.5) * WIDTH;
    dragTo.y = (1 - (event.clientY - rect.top) / rect.height) * HEIGHT;
  };
  const ballAt = (): Ball | null => {
    for (const ball of balls) {
      const p = ball.body.translation();
      if (Math.hypot(p.x - dragTo.x, p.y - dragTo.y) <= RADIUS) return ball;
    }
    return null;
  };
  const onDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    aim(event);
    grabbed = ballAt();
    if (!grabbed) return;
    grabbed.body.enableCcd(true);
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
  };
  const onMove = (event: PointerEvent) => {
    aim(event);
    if (!grabbed) canvas.style.cursor = ballAt() ? "grab" : "";
  };
  const onUp = (event: PointerEvent) => {
    if (!grabbed) return;
    grabbed.body.enableCcd(false);
    grabbed = null;
    canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "";
  };
  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);

  const resize = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  const scale = new Vector3(RADIUS, RADIUS, RADIUS);
  let last = performance.now();
  let owed = 0;
  let raf = 0;

  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const elapsed = Math.min(0.1, (now - last) / 1000);
    last = now;

    pour += elapsed * POUR_PER_SECOND;
    while (pour >= 1 && balls.length < wanted) {
      add();
      pour -= 1;
    }
    pour = Math.min(pour, 1);
    while (balls.length > wanted) {
      const ball = balls.pop();
      if (ball === grabbed) grabbed = null;
      if (ball) world.removeRigidBody(ball.body);
    }

    owed += elapsed;
    while (owed >= STEP) {
      if (grabbed) {
        const p = grabbed.body.translation();
        const vx = (dragTo.x - p.x) * 14;
        const vy = (dragTo.y - p.y) * 14;
        const scale = Math.min(1, 45 / (Math.hypot(vx, vy) || 1));
        grabbed.body.setLinvel({ x: vx * scale, y: vy * scale, z: grabbed.body.linvel().z }, true);
      }
      world.step();
      owed -= STEP;
    }

    instances.count = balls.length;
    balls.forEach((ball, index) => {
      const p = ball.body.translation();
      const q = ball.body.rotation();
      position.set(p.x, p.y, 0);
      rotation.set(q.x, q.y, q.z, q.w);
      instances.setMatrixAt(index, matrix.compose(position, rotation, scale));
    });
    instances.instanceMatrix.needsUpdate = true;

    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(frame);

  return {
    setCount(count) {
      wanted = Math.max(0, Math.min(MAX_BALLS, Math.round(count)));
    },
    drop() {
      for (const ball of balls) world.removeRigidBody(ball.body);
      balls.length = 0;
      grabbed = null;
    },
    shake() {
      for (const { body } of balls) {
        const v = body.linvel();
        body.setLinvel({ x: v.x + spin() * 0.6, y: v.y + 8 + Math.random() * 8, z: v.z }, true);
        body.setAngvel({ x: 0, y: 0, z: spin() }, true);
      }
    },
    dispose() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      world.free();
      geometry.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}
