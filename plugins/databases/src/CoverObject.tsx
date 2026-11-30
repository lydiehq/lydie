// A board card's image drawn as a thing rather than a crop (`layout.coverStyle`): a book with its
// spine and page edges, or a video cassette in its sleeve that slides out on hover. CSS 3D only:
// one element per face, `preserve-3d`, no canvas and no measuring.
//
// The objects' own materials (black plastic, paper, cardboard) are fixed colours, not theme
// colours: a cassette is black in dark mode too. Everything around them follows the theme.
import type { CSSProperties } from "react";

export type CoverStyle = "book" | "cassette";

// The cover area's height for drawn objects (flat covers are 120).
export const OBJECT_COVER_HEIGHT = 216;

// A stable hue from a title, for objects without an image.
export function titleHue(title: string): number {
  let h = 0;
  for (const ch of title) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return h;
}

// The object in a list row: the card's object at a third of its size, no shelf. Hovering the
// row (`group/object` on the row) turns the book or slides the tape out, as on a card.
export const ROW_OBJECT = { width: 56, height: 72, scale: 0.36 } as const;

export function CoverObject({
  style,
  src,
  title,
  size = "card",
}: {
  style: CoverStyle;
  src: string | null;
  title: string;
  size?: "card" | "row";
}) {
  if (size === "row") {
    return (
      <div
        className="relative shrink-0"
        style={{ width: ROW_OBJECT.width, height: ROW_OBJECT.height, perspective: 900 }}
        data-cover-style={style}
        aria-hidden
      >
        <div
          aria-hidden
          className="absolute bottom-0.5 left-1/2 h-1.5 w-11 -translate-x-1/2 rounded-[50%] bg-gray-950/25 blur-[3px]"
        />
        <div
          className="absolute bottom-1.5 left-1/2 flex justify-center"
          style={{
            width: 160,
            marginLeft: -80,
            transform: `scale(${ROW_OBJECT.scale})`,
            transformOrigin: "bottom center",
            transformStyle: "preserve-3d",
          }}
        >
          {style === "book" ? (
            <Book src={src} title={title} />
          ) : (
            <Cassette src={src} title={title} />
          )}
        </div>
      </div>
    );
  }
  return (
    <div
      className="group/object relative flex size-full items-end justify-center overflow-hidden bg-gradient-to-b from-gray-950/[0.015] to-gray-950/[0.06] pb-3"
      style={{ perspective: 900 }}
      data-cover-style={style}
    >
      {/* The shadow on the shelf, wider as the object turns away. */}
      <div
        aria-hidden
        className="absolute bottom-1.5 left-1/2 h-3 w-36 -translate-x-1/2 rounded-[50%] bg-gray-950/25 blur-md transition-all duration-500 group-hover/object:w-28 group-hover/object:bg-gray-950/20"
      />
      {style === "book" ? <Book src={src} title={title} /> : <Cassette src={src} title={title} />}
    </div>
  );
}

// A CSS `url()` for an image, or undefined: https (or a local blob: from an attachment) only,
// quoted so a `"` or `\\` in the address cannot end the string.
function cssUrl(src: string | null): string | undefined {
  if (!src) return undefined;
  try {
    const url = new URL(src);
    if (url.protocol !== "https:" && url.protocol !== "blob:") return undefined;
    return `url(${JSON.stringify(url.href)})`;
  } catch {
    return undefined;
  }
}

const face: CSSProperties = { position: "absolute", backfaceVisibility: "hidden" };

// ---- Book: 112 × 164, 22 thick; the spine faces the left, turned toward you on hover.

const BW = 112;
const BH = 164;
const BT = 22;

function Book({ src, title }: { src: string | null; title: string }) {
  const hue = titleHue(title);
  const art = cssUrl(src);
  const plain = `linear-gradient(160deg, hsl(${hue} 45% 42%), hsl(${(hue + 30) % 360} 50% 26%))`;
  return (
    <div
      className="relative transition-transform duration-500 ease-out [transform:rotateX(6deg)_rotateY(32deg)] group-hover/object:[transform:rotateX(2deg)_rotateY(14deg)_translateY(-6px)]"
      style={{ width: BW, height: BH, transformStyle: "preserve-3d" }}
    >
      {/* Front cover: the image, a crease along the hinge and a little gloss. */}
      <div
        style={{
          ...face,
          inset: 0,
          transform: `translateZ(${BT / 2}px)`,
          backgroundImage: art ?? plain,
          backgroundSize: "cover",
          backgroundPosition: "center",
          borderRadius: "1px 3px 3px 1px",
          boxShadow: "inset 0 0 0 1px rgba(0,0,0,.08)",
        }}
      >
        <div
          className="absolute inset-0"
          style={{
            borderRadius: "inherit",
            background:
              "linear-gradient(90deg, rgba(0,0,0,.35) 0, rgba(255,255,255,.22) 2px, rgba(0,0,0,.12) 5px, transparent 10px), linear-gradient(115deg, rgba(255,255,255,.18) 0%, transparent 40%)",
          }}
        />
        {!src && (
          <span className="absolute inset-x-3 top-5 font-serif text-[13px] leading-tight font-semibold text-[#fdf8ee]">
            {title}
          </span>
        )}
      </div>
      {/* Spine: the cover's own colours, darkened, with the title running down it. */}
      <div
        style={{
          ...face,
          width: BT,
          height: BH,
          left: (BW - BT) / 2,
          transform: `rotateY(-90deg) translateZ(${BW / 2}px)`,
          backgroundImage: art ?? plain,
          backgroundSize: "auto 100%",
          backgroundPosition: "left center",
          borderRadius: 2,
        }}
      >
        <div
          className="absolute inset-0 flex items-center justify-center overflow-hidden"
          style={{
            background:
              "linear-gradient(90deg, rgba(0,0,0,.55), rgba(0,0,0,.35) 45%, rgba(0,0,0,.6))",
            backdropFilter: "blur(6px)",
          }}
        >
          <span
            className="max-h-[150px] truncate text-[9px] font-semibold tracking-wide text-[#f6f1e7]"
            style={{ writingMode: "vertical-rl" }}
          >
            {title}
          </span>
        </div>
      </div>
      {/* Page edges, right and top. */}
      <div
        style={{
          ...face,
          width: BT - 2,
          height: BH - 4,
          top: 2,
          left: (BW - BT) / 2 + 1,
          transform: `rotateY(90deg) translateZ(${BW / 2 - 2}px)`,
          background:
            "repeating-linear-gradient(90deg, #f4efe4 0 1px, #e2dccd 1px 2px), linear-gradient(#fff, #e9e3d4)",
          backgroundBlendMode: "multiply",
        }}
      />
      <div
        style={{
          ...face,
          width: BW - 4,
          height: BT - 2,
          left: 1,
          top: (BH - BT) / 2 + 1,
          transform: `rotateX(90deg) translateZ(${BH / 2 - 2}px)`,
          background: "repeating-linear-gradient(0deg, #f4efe4 0 1px, #ddd6c6 1px 2px)",
        }}
      />
      {/* Back cover, seen through nothing but closing the box. */}
      <div
        style={{
          ...face,
          inset: 0,
          transform: `rotateY(180deg) translateZ(${BT / 2}px)`,
          background: `hsl(${hue} 30% 22%)`,
          borderRadius: 3,
        }}
      />
    </div>
  );
}

// ---- Cassette: a cardboard sleeve, 96 × 152, 24 thick, open at the top; the tape inside rises
// out of it on hover, its reels turning.

const CW = 96;
const CH = 152;
const CT = 24;

function Cassette({ src, title }: { src: string | null; title: string }) {
  const hue = titleHue(title);
  const art =
    cssUrl(src) ?? `linear-gradient(170deg, hsl(${hue} 70% 45%), hsl(${(hue + 50) % 360} 70% 22%))`;
  return (
    <div
      className="relative transition-transform duration-500 ease-out [transform:rotateX(6deg)_rotateY(30deg)] group-hover/object:[transform:rotateX(8deg)_rotateY(18deg)]"
      style={{ width: CW, height: CH, transformStyle: "preserve-3d" }}
    >
      <Tape title={title} />
      {/* Sleeve front: the poster between black bands, the VHS mark, a rental sticker. */}
      <div
        style={{
          ...face,
          inset: 0,
          transform: `translateZ(${CT / 2}px)`,
          background: "#111",
          borderRadius: 3,
          overflow: "hidden",
        }}
      >
        <div
          className="absolute inset-x-0 top-[10px] bottom-[22px]"
          style={{ backgroundImage: art, backgroundSize: "cover", backgroundPosition: "center" }}
        />
        {!src && (
          <span className="absolute inset-x-2.5 top-6 text-[13px] leading-tight font-bold text-[#fff7e6]">
            {title}
          </span>
        )}
        <div className="absolute inset-x-0 bottom-0 flex h-[22px] items-center justify-between px-2">
          <span className="rounded-[2px] border border-[#e9e2d0] px-1 text-[8px] leading-[11px] font-black tracking-[0.12em] text-[#e9e2d0]">
            VHS
          </span>
          <span className="h-1 w-9 rounded-full bg-[linear-gradient(90deg,#e4572e,#f3a712,#4fb286)]" />
        </div>
        <div
          className="absolute top-[16px] right-[-16px] rotate-[38deg] bg-[#f3d34a] px-4 text-[7px] leading-[11px] font-bold text-[#3a2b00] shadow-sm"
          aria-hidden
        >
          Be kind, rewind
        </div>
        <div
          className="absolute inset-0"
          style={{
            background:
              "linear-gradient(115deg, rgba(255,255,255,.2) 0%, transparent 35%), linear-gradient(90deg, rgba(0,0,0,.25), transparent 8px)",
          }}
        />
      </div>
      {/* Spine: black, a stripe of the poster's colour, the title. */}
      <div
        style={{
          ...face,
          width: CT,
          height: CH,
          left: (CW - CT) / 2,
          transform: `rotateY(-90deg) translateZ(${CW / 2}px)`,
          background: "#161616",
          borderRadius: 2,
          overflow: "hidden",
        }}
      >
        <div
          className="absolute inset-x-0 top-2 h-7"
          style={{ backgroundImage: art, backgroundSize: "cover", filter: "saturate(1.3)" }}
        />
        <span
          className="absolute top-11 left-1/2 max-h-[96px] -translate-x-1/2 truncate text-[9px] font-bold tracking-wide text-[#efe8d8]"
          style={{ writingMode: "vertical-rl" }}
        >
          {title}
        </span>
      </div>
      {/* Sleeve back and right side, so it reads as a box from any angle on the way. */}
      <div
        style={{
          ...face,
          inset: 0,
          transform: `rotateY(180deg) translateZ(${CT / 2}px)`,
          background: "#1b1b1b",
          borderRadius: 3,
        }}
      />
      <div
        style={{
          ...face,
          width: CT,
          height: CH,
          left: (CW - CT) / 2,
          transform: `rotateY(90deg) translateZ(${CW / 2}px)`,
          background: "#141414",
        }}
      />
    </div>
  );
}

// The tape itself, inside the sleeve: a black shell with a label and two reel windows.
function Tape({ title }: { title: string }) {
  return (
    <div
      className="absolute left-[5px] top-[4px] transition-transform duration-700 ease-out group-hover/object:[transform:translateY(-50px)]"
      style={{ width: CW - 10, height: CH - 10, transformStyle: "preserve-3d" }}
    >
      <div
        style={{
          ...face,
          inset: 0,
          transform: `translateZ(${CT / 2 - 3}px)`,
          background: "linear-gradient(#2a2a2a, #121212)",
          borderRadius: 4,
          boxShadow: "inset 0 1px 0 rgba(255,255,255,.12)",
        }}
      >
        {/* Label, written on by hand. */}
        <div className="absolute inset-x-2 top-1.5 rounded-[2px] bg-[#f5f0e2] px-1.5 py-0.5">
          <div className="h-px bg-[#d45a3a]" />
          <p className="mt-0.5 truncate font-[cursive] text-[10px] leading-tight text-[#1d2a6b]">
            {title}
          </p>
          <div className="mt-0.5 h-px bg-[#9bb3d6]" />
        </div>
        {/* Reel window. */}
        <div className="absolute inset-x-3 top-[33px] flex h-6 items-center justify-between rounded-[3px] bg-[#0b0b0b] px-1.5 ring-1 ring-[#3a3a3a]">
          <Reel />
          <div className="h-1 w-5 rounded-full bg-[#3b2a1e]" />
          <Reel />
        </div>
      </div>
    </div>
  );
}

function Reel() {
  return (
    <div className="relative size-[18px] rounded-full bg-[#e8e3d6] group-hover/object:animate-[spin_1.6s_linear_infinite]">
      {[0, 60, 120].map((deg) => (
        <div
          key={deg}
          className="absolute top-1/2 left-1/2 h-[3px] w-[14px] -translate-1/2 rounded-full bg-[#2a2a2a]"
          style={{ rotate: `${deg}deg` }}
        />
      ))}
      <div className="absolute top-1/2 left-1/2 size-[7px] -translate-1/2 rounded-full bg-[#e8e3d6] ring-2 ring-[#2a2a2a]" />
    </div>
  );
}
