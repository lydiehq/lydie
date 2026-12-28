import { expect, test } from "bun:test";

import { DOODLE_COLORS } from "../../../../packages/ui/src/identity/doodles";
import { ICON_COLORS, pageIcon } from "./page-icon";

test("every form the web writes is read, and no drawing's name is shown as text", () => {
  const read = (icon: unknown, dark = false) => pageIcon({ icon }, { size: 20, dark });
  for (const icon of ["🚀", "A", "lucide:pizza", "mingcute:a:b:c"])
    expect(read(` ${icon} `)).toEqual({ kind: "text", text: icon });
  for (const icon of [undefined, 5, " ", "doodle:nope", "mingcute:no-such-icon"])
    expect(read(icon)).toBeNull();

  const star = read("doodle:star");
  expect(star).toMatchObject({ kind: "drawing", color: "#525252" });
  expect(read("doodle:star:teal")).toEqual(star);
  expect(read("doodle:star", true)).toMatchObject({ color: "#a5a5a5" });
  expect(read("doodle:star:blue")).toMatchObject({ color: "#155dfc" });
  expect(read("mingcute:pizza:blue")).toMatchObject({ kind: "drawing", color: "#155dfc" });
});

test("a drawing has the web's colours", () => {
  expect(Object.keys(ICON_COLORS)).toEqual(Object.keys(DOODLE_COLORS));
});
