import RAPIER from "@dimforge/rapier3d-compat";
import { MARK_BALL } from "@lydie/ui";
import {
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  OrthographicCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderer,
} from "three";

// The falling marks. Flat to look at: every ball is painted the way the loader paints its one
// (`RollingMark`), a disc in one colour with the slab's cut across it, so only the cut moving
// tells that it turns. Underneath they are real balls on a board that leans back from the viewer:
// they stay in one layer, and rolling down or along the board turns them over, which is the
// loader's roll.

export const MAX_BALLS = 180;

// The box, in ball diameters: what the canvas shows, open at the top.
const WIDTH = 16;
const HEIGHT = 12;
const RADIUS = 0.5;
const POUR_PER_SECOND = 40;
const STEP = 1 / 60;
// Drawn a little larger than the ball, so the rim has room to fade out.
const QUAD = 1.08;

export type BallsScene = {
  setCount: (count: number) => void;
  drop: () => void;
  shake: () => void;
  dispose: () => void;
};

type Ball = { body: RAPIER.RigidBody };

// Any CSS colour (oklch included) as sRGB numbers.
function cssColor(value: string): [number, number, number] {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [1, 1, 1];
  ctx.fillStyle = value;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return [(r ?? 255) / 255, (g ?? 255) / 255, (b ?? 255) / 255];
}

// The slab's normal with the mark upright: from the band's frame (tilt undone, y down) to the
// screen with y up.
const REST = (() => {
  const [x, y, z] = MARK_BALL.n;
  const ct = Math.cos(MARK_BALL.tilt);
  const st = Math.sin(MARK_BALL.tilt);
  return new Vector3(x * ct + y * st, x * st - y * ct, z);
})();

// `RollingMark`'s paint, per fragment: distances in pixels to the rim and to the slab, joined
// with a rounded corner, and half a pixel of fade.
const FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uPixels;
  uniform float uOffset;
  uniform float uWidth;
  uniform float uRound;
  varying vec2 vAt;
  varying vec3 vSlab;
  void main() {
    float rr = dot(vAt, vAt);
    float z = sqrt(max(0.0, 1.0 - rr));
    float zz = max(z, 0.02);
    float dr = (1.0 - sqrt(rr)) * uPixels;
    float gl = max(length(vSlab.xy - vSlab.z * vAt / zz), 1e-6);
    float ds = ((abs(dot(vec3(vAt, z), vSlab) - uOffset) - uWidth / 2.0) / gl) * uPixels;
    float k = uRound * uPixels;
    float sd = dr > k && ds > k
      ? min(dr, ds)
      : k - length(max(vec2(k - dr, k - ds), 0.0));
    float alpha = clamp(sd + 0.5, 0.0, 1.0);
    if (alpha <= 0.0) discard;
    gl_FragColor = vec4(uColor, alpha);
  }
`;

const VERTEX = /* glsl */ `
  attribute vec3 slab;
  varying vec2 vAt;
  varying vec3 vSlab;
  void main() {
    vAt = position.xy * ${QUAD.toFixed(2)};
    vSlab = slab;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

export async function createBallsScene(
  canvas: HTMLCanvasElement,
  initial: { count: number },
): Promise<BallsScene> {
  await RAPIER.init();

  const renderer = new WebGLRenderer({ canvas, antialias: false, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const scene = new Scene();
  const camera = new OrthographicCamera(-WIDTH / 2, WIDTH / 2, HEIGHT, 0, -10, 10);

  const material = new ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      // The canvas's text colour, so the page decides it.
      uColor: { value: cssColor(getComputedStyle(canvas).color) },
      uPixels: { value: 1 },
      uOffset: { value: MARK_BALL.d },
      uWidth: { value: MARK_BALL.w },
      uRound: { value: MARK_BALL.k },
    },
  });
  const geometry = new PlaneGeometry(2, 2);
  const slabs = new InstancedBufferAttribute(new Float32Array(MAX_BALLS * 3), 3);
  geometry.setAttribute("slab", slabs);
  const instances = new InstancedMesh(geometry, material, MAX_BALLS);
  instances.frustumCulled = false;
  instances.count = 0;
  scene.add(instances);

  // Gravity pulls down and, more gently, into the board behind the balls.
  const world = new RAPIER.World({ x: 0, y: -24, z: -5 });
  world.timestep = STEP;
  const Rule = RAPIER.CoefficientCombineRule;
  const wall = (
    [hx, hy, hz]: [number, number, number],
    [x, y, z]: [number, number, number],
    friction = 0.2,
    rule = Rule.Average,
  ) =>
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setTranslation(x, y, z)
        .setFriction(friction)
        .setFrictionCombineRule(rule),
    );
  const T = 1;
  const TALL = HEIGHT * 3;
  wall([WIDTH / 2 + T, T, 2], [0, -T, 0]);
  wall([T, TALL, 2], [-WIDTH / 2 - T, TALL, 0]);
  wall([T, TALL, 2], [WIDTH / 2 + T, TALL, 0]);
  // The board grips, so a ball moving over it rolls; the pane in front only keeps them in.
  wall([WIDTH, TALL, T], [0, TALL, -RADIUS - T], 1.2, Rule.Max);
  wall([WIDTH, TALL, T], [0, TALL, RADIUS + 0.02 + T], 0, Rule.Min);

  const balls: Ball[] = [];
  let wanted = Math.min(MAX_BALLS, initial.count);
  let pour = 0;

  const spin = () => (Math.random() - 0.5) * 12;
  const randomTurn = () => {
    const q = new Quaternion(
      Math.random() - 0.5,
      Math.random() - 0.5,
      Math.random() - 0.5,
      Math.random() - 0.5,
    ).normalize();
    return { x: q.x, y: q.y, z: q.z, w: q.w };
  };
  const release = (body: RAPIER.RigidBody) => {
    body.setTranslation(
      {
        x: (Math.random() - 0.5) * (WIDTH - 2.4 * RADIUS),
        y: HEIGHT + 1 + Math.random() * 4,
        z: 0,
      },
      true,
    );
    body.setRotation(randomTurn(), true);
    body.setLinvel({ x: 0, y: -4, z: 0 }, true);
    body.setAngvel({ x: spin(), y: spin(), z: spin() }, true);
  };
  const add = () => {
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setLinearDamping(0.05).setAngularDamping(0.25),
    );
    // Slippery against each other, so they do not stop one another turning.
    world.createCollider(
      RAPIER.ColliderDesc.ball(RADIUS).setRestitution(0.35).setFriction(0.15),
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
    material.uniforms.uPixels!.value = (renderer.domElement.height / HEIGHT) * RADIUS;
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();

  const matrix = new Matrix4();
  const rotation = new Quaternion();
  const normal = new Vector3();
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
      // Only the position goes to the quad: it always faces the viewer. The turn goes to the cut.
      matrix.makeScale(RADIUS * QUAD, RADIUS * QUAD, 1).setPosition(p.x, p.y, 0);
      instances.setMatrixAt(index, matrix);
      normal.copy(REST).applyQuaternion(rotation.set(q.x, q.y, q.z, q.w));
      slabs.setXYZ(index, normal.x, normal.y, normal.z);
    });
    instances.instanceMatrix.needsUpdate = true;
    slabs.needsUpdate = true;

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
        body.setAngvel({ x: spin(), y: spin(), z: spin() }, true);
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
