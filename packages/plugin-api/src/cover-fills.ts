// Without imports: the phone app's build reads these tables by path.

// The colours a cover can be instead of an image, by the name kept in the file (`cover: blue`), in
// the order pickers show them: strong ones, then soft ones. They look the same in both themes:
// shades 400-600, which the dark theme leaves as they are, or literals (the gray ramp mirrors in
// dark mode, the pale shades turn dark, and Tailwind has no brown).
export const COVER_COLORS = {
  gray: "bg-[oklch(0.556_0_0)]",
  brown: "bg-[oklch(0.55_0.08_55)]",
  red: "bg-red-500",
  orange: "bg-orange-500",
  yellow: "bg-yellow-400",
  green: "bg-green-500",
  teal: "bg-teal-500",
  blue: "bg-blue-500",
  indigo: "bg-indigo-500",
  purple: "bg-purple-500",
  pink: "bg-pink-500",
  black: "bg-[oklch(0.25_0_0)]",
  sand: "bg-[oklch(0.9_0.035_80)]",
  blush: "bg-[oklch(0.88_0.055_15)]",
  mint: "bg-[oklch(0.9_0.06_160)]",
  sky: "bg-[oklch(0.88_0.055_235)]",
  lavender: "bg-[oklch(0.86_0.06_300)]",
} as const;
export type CoverColor = keyof typeof COVER_COLORS;

// The gradients a cover can be, by the name in the file (`cover: gradient:dusk`). `color` is the
// gradient's colour on the whole: it says whether the cover is light or dark. Literal colours, the
// same in both themes.
export const COVER_GRADIENTS = {
  dawn: {
    color: "oklch(0.87 0.08 50)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.9 0.06 85), oklch(0.85 0.1 45) 50%, oklch(0.82 0.1 10))",
  },
  peach: {
    color: "oklch(0.78 0.14 45)",
    image: "linear-gradient(100deg in oklab, oklch(0.86 0.13 80), oklch(0.72 0.18 25))",
  },
  sunset: {
    color: "oklch(0.64 0.19 20)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.75 0.17 60), oklch(0.64 0.22 20) 50%, oklch(0.5 0.2 330))",
  },
  berry: {
    color: "oklch(0.58 0.22 345)",
    image: "linear-gradient(100deg in oklab, oklch(0.68 0.21 5), oklch(0.48 0.22 310))",
  },
  dusk: {
    color: "oklch(0.6 0.14 310)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.5 0.15 275), oklch(0.62 0.16 320) 55%, oklch(0.78 0.12 45))",
  },
  iris: {
    color: "oklch(0.58 0.19 285)",
    image: "linear-gradient(100deg in oklab, oklch(0.6 0.19 260), oklch(0.6 0.22 305))",
  },
  ocean: {
    color: "oklch(0.62 0.14 235)",
    image: "linear-gradient(100deg in oklab, oklch(0.48 0.16 260), oklch(0.76 0.12 205))",
  },
  lagoon: {
    color: "oklch(0.78 0.11 190)",
    image: "linear-gradient(100deg in oklab, oklch(0.7 0.12 225), oklch(0.86 0.12 160))",
  },
  meadow: {
    color: "oklch(0.8 0.15 140)",
    image: "linear-gradient(100deg in oklab, oklch(0.7 0.14 160), oklch(0.89 0.15 115))",
  },
  haze: {
    color: "oklch(0.89 0.05 270)",
    image:
      "linear-gradient(100deg in oklab, oklch(0.9 0.05 220), oklch(0.88 0.06 300) 55%, oklch(0.91 0.05 20))",
  },
  aurora: {
    color: "oklch(0.36 0.08 220)",
    image:
      "radial-gradient(60% 120% at 25% 0% in oklab, oklch(0.72 0.15 165 / 0.85), transparent), radial-gradient(55% 130% at 80% 10% in oklab, oklch(0.58 0.2 300 / 0.85), transparent), linear-gradient(oklch(0.27 0.06 260), oklch(0.22 0.05 270))",
  },
  night: {
    color: "oklch(0.29 0.06 275)",
    image: "linear-gradient(100deg in oklab, oklch(0.2 0.03 265), oklch(0.4 0.11 285))",
  },
} as const;
export type CoverGradient = keyof typeof COVER_GRADIENTS;
