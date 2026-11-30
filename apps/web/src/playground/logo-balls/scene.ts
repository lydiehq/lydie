import RAPIER from "@dimforge/rapier3d-compat";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  EdgesGeometry,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PCFShadowMap,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Raycaster,
  Scene,
  ShadowMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import { markBallMesh } from "./mark-ball.ts";
import type { MarkBallShape } from "./mark-ball.ts";

// The falling marks: one instanced mesh, a ball collider each, in an open box. Plain three.js and
// Rapier, kept out of React; the component only passes settings in.

export const MAX_BALLS = 250;

const RADIUS = 0.5;
// The box, inside: width, height, depth.
const BOX = { w: 8, h: 6, d: 4.5 };
const POUR_PER_SECOND = 45;
const STEP = 1 / 60;

export type BallsScene = {
  setCount: (count: number) => void;
  setColors: (colors: string[]) => void;
  setShape: (shape: MarkBallShape) => void;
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
  if (!ctx) return new Color(value);
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB((r ?? 0) / 255, (g ?? 0) / 255, (b ?? 0) / 255, "srgb");
}

export async function createBallsScene(
  canvas: HTMLCanvasElement,
  initial: { count: number; colors: string[]; shape: MarkBallShape },
): Promise<BallsScene> {
  await RAPIER.init();

  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.55;

  const camera = new PerspectiveCamera(32, 1, 0.1, 200);
  const target = new Vector3(0, BOX.h * 0.42, 0);
  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 8;
  controls.maxDistance = 60;
  camera.position.set(0, BOX.h * 0.75, 20);

  const sun = new DirectionalLight(0xffffff, 2.4);
  sun.position.set(5, 14, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -9;
  sun.shadow.camera.right = 9;
  sun.shadow.camera.top = 9;
  sun.shadow.camera.bottom = -9;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 40;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  scene.add(sun);

  // The page shows through: the floor only takes shadows, the box is its edges.
  const floor = new Mesh(new PlaneGeometry(60, 60), new ShadowMaterial({ opacity: 0.16 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const line = cssColor(getComputedStyle(canvas).color);
  const boxGeometry = new BoxGeometry(BOX.w, BOX.h, BOX.d);
  const edges = new LineSegments(
    new EdgesGeometry(boxGeometry),
    new LineBasicMaterial({ color: line, transparent: true, opacity: 0.45 }),
  );
  edges.position.y = BOX.h / 2;
  scene.add(edges);

  const geometries = new Map<MarkBallShape, BufferGeometry>();
  const geometryFor = (shape: MarkBallShape) => {
    let geometry = geometries.get(shape);
    if (!geometry) {
      const mesh = markBallMesh(shape);
      geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(mesh.positions, 3));
      geometry.setAttribute("normal", new BufferAttribute(mesh.normals, 3));
      geometry.setIndex(new BufferAttribute(mesh.indices, 1));
      geometries.set(shape, geometry);
    }
    return geometry;
  };
  const material = new MeshStandardMaterial({ roughness: 0.38, metalness: 0 });
  const instances = new InstancedMesh(geometryFor(initial.shape), material, MAX_BALLS);
  instances.castShadow = true;
  instances.receiveShadow = true;
  // Instances move every frame; the box is always in view.
  instances.frustumCulled = false;
  instances.count = 0;
  scene.add(instances);

  const world = new RAPIER.World({ x: 0, y: -22, z: 0 });
  world.timestep = STEP;
  const wall = (hx: number, hy: number, hz: number, x: number, y: number, z: number) =>
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.7),
    );
  const T = 0.5;
  wall(BOX.w / 2 + T, T, BOX.d / 2 + T, 0, -T, 0);
  wall(T, BOX.h / 2, BOX.d / 2 + T, -BOX.w / 2 - T, BOX.h / 2, 0);
  wall(T, BOX.h / 2, BOX.d / 2 + T, BOX.w / 2 + T, BOX.h / 2, 0);
  wall(BOX.w / 2, BOX.h / 2, T, 0, BOX.h / 2, -BOX.d / 2 - T);
  wall(BOX.w / 2, BOX.h / 2, T, 0, BOX.h / 2, BOX.d / 2 + T);
  // The table around the box, for what gets thrown out.
  wall(30, T, 30, 0, -T - 0.001, 0);

  const balls: Ball[] = [];
  let wanted = Math.min(MAX_BALLS, initial.count);
  let colors = initial.colors.map(cssColor);
  let pour = 0;

  const paint = (index: number) => {
    instances.setColorAt(index, colors[index % colors.length] ?? new Color("#888"));
    if (instances.instanceColor) instances.instanceColor.needsUpdate = true;
  };

  const spin = () => (Math.random() - 0.5) * 8;
  const randomTurn = () => {
    const q = new Quaternion(
      Math.random() - 0.5,
      Math.random() - 0.5,
      Math.random() - 0.5,
      Math.random() - 0.5,
    ).normalize();
    return { x: q.x, y: q.y, z: q.z, w: q.w };
  };
  const above = () => ({
    x: (Math.random() - 0.5) * (BOX.w - 2.4 * RADIUS),
    y: BOX.h + 1.5 + Math.random() * 3,
    z: (Math.random() - 0.5) * (BOX.d - 2.4 * RADIUS),
  });

  const add = () => {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, 0, 0)
        .setLinearDamping(0.05)
        .setAngularDamping(0.35),
    );
    world.createCollider(
      RAPIER.ColliderDesc.ball(RADIUS).setRestitution(0.4).setFriction(0.6),
      body,
    );
    balls.push({ body });
    release(body);
    paint(balls.length - 1);
  };
  const release = (body: RAPIER.RigidBody) => {
    body.setTranslation(above(), true);
    body.setRotation(randomTurn(), true);
    body.setLinvel({ x: 0, y: -4, z: 0 }, true);
    body.setAngvel({ x: spin(), y: spin(), z: spin() }, true);
  };

  // Grabbing: the ball follows the pointer on a plane facing the camera, by its velocity, so it
  // still pushes the others and keeps its speed when let go.
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  const dragPlane = new Plane();
  const dragTo = new Vector3();
  let grabbed: Ball | null = null;

  const aim = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
  };
  const ballAt = (): Ball | null => {
    const { origin, direction } = raycaster.ray;
    let best: Ball | null = null;
    let nearest = Infinity;
    const centre = new Vector3();
    for (const ball of balls) {
      const p = ball.body.translation();
      centre.set(p.x - origin.x, p.y - origin.y, p.z - origin.z);
      const along = centre.dot(direction);
      if (along < 0 || along > nearest) continue;
      if (centre.lengthSq() - along * along <= RADIUS * RADIUS) {
        nearest = along;
        best = ball;
      }
    }
    return best;
  };
  const onDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    aim(event);
    const ball = ballAt();
    if (!ball) return;
    grabbed = ball;
    const p = ball.body.translation();
    dragTo.set(p.x, p.y, p.z);
    dragPlane.setFromNormalAndCoplanarPoint(camera.getWorldDirection(new Vector3()), dragTo);
    ball.body.enableCcd(true);
    controls.enabled = false;
    canvas.setPointerCapture(event.pointerId);
    canvas.style.cursor = "grabbing";
  };
  const onMove = (event: PointerEvent) => {
    aim(event);
    if (grabbed) raycaster.ray.intersectPlane(dragPlane, dragTo);
    else canvas.style.cursor = ballAt() ? "grab" : "";
  };
  const onUp = (event: PointerEvent) => {
    if (!grabbed) return;
    grabbed.body.enableCcd(false);
    grabbed = null;
    controls.enabled = true;
    canvas.releasePointerCapture(event.pointerId);
    canvas.style.cursor = "";
  };
  // Capture phase, so a grab is decided before the orbit controls see the press.
  canvas.addEventListener("pointerdown", onDown, { capture: true });
  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("pointerup", onUp);
  canvas.addEventListener("pointercancel", onUp);

  const resize = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // Far enough back that the box fits, whichever side is the tight one.
    const fit = Math.max(1, (BOX.w + 2) / (BOX.h + 3) / camera.aspect);
    const distance = 20 * fit;
    camera.position.sub(controls.target).setLength(distance).add(controls.target);
    camera.updateProjectionMatrix();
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
        const v = new Vector3(dragTo.x - p.x, dragTo.y - p.y, dragTo.z - p.z).multiplyScalar(14);
        grabbed.body.setLinvel(v.clampLength(0, 45), true);
      }
      world.step();
      owed -= STEP;
    }

    instances.count = balls.length;
    balls.forEach((ball, index) => {
      const p = ball.body.translation();
      // Rolled off the table: back to the top.
      if (p.y < -5 || Math.abs(p.x) > 29 || Math.abs(p.z) > 29) release(ball.body);
      const q = ball.body.rotation();
      position.set(p.x, p.y, p.z);
      rotation.set(q.x, q.y, q.z, q.w);
      instances.setMatrixAt(index, matrix.compose(position, rotation, scale));
    });
    instances.instanceMatrix.needsUpdate = true;

    controls.update();
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(frame);

  return {
    setCount(count) {
      wanted = Math.max(0, Math.min(MAX_BALLS, Math.round(count)));
    },
    setColors(next) {
      colors = next.map(cssColor);
      balls.forEach((_, index) => paint(index));
    },
    setShape(shape) {
      instances.geometry = geometryFor(shape);
    },
    drop() {
      for (const ball of balls) world.removeRigidBody(ball.body);
      balls.length = 0;
      grabbed = null;
    },
    shake() {
      for (const { body } of balls) {
        const v = body.linvel();
        body.setLinvel(
          { x: v.x + spin() * 0.5, y: v.y + 6 + Math.random() * 5, z: v.z + spin() * 0.5 },
          true,
        );
        body.setAngvel({ x: spin() * 2, y: spin() * 2, z: spin() * 2 }, true);
      }
    },
    dispose() {
      cancelAnimationFrame(raf);
      observer.disconnect();
      canvas.removeEventListener("pointerdown", onDown, { capture: true });
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      controls.dispose();
      world.free();
      for (const geometry of geometries.values()) geometry.dispose();
      material.dispose();
      boxGeometry.dispose();
      edges.geometry.dispose();
      edges.material.dispose();
      floor.geometry.dispose();
      floor.material.dispose();
      environment.dispose();
      room.dispose();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}
