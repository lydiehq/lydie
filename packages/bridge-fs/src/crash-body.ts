// Large enough that a kill can land in the middle of writing it.
export const crashBody = (i: number, state: "made" | "changed") =>
  `${state} ${i}\n\n${"Lorem ipsum dolor sit amet. ".repeat(4000)}\n\nend of ${state} ${i}\n`;
