import { describe, expect, it } from "bun:test";

import {
  loadIconSet,
  loadSetIcon,
  parseSetIcon,
  searchSetIcons,
  setIcon,
  setIconBody,
  setIconLabel,
} from "./icon-sets";
import { SHARD_SIZE, SHARDS } from "./mingcute/index";

describe("set icons", () => {
  it("are kept as text, the colour left out when gray", () => {
    expect(setIcon("mingcute", "pizza")).toBe("mingcute:pizza");
    expect(setIcon("mingcute", "pizza", "blue")).toBe("mingcute:pizza:blue");
    expect(parseSetIcon("mingcute:pizza:blue")).toEqual({
      set: "mingcute",
      name: "pizza",
      color: "blue",
    });
    expect(parseSetIcon("mingcute:pizza")?.color).toBe("gray");
    expect(parseSetIcon("mingcute:pizza:teal")?.color).toBe("gray");
    for (const icon of ["🍕", "doodle:star", "lucide:pizza", "mingcute:", "mingcute:a:b:c", null])
      expect(parseSetIcon(icon)).toBeNull();
  });

  it("are named for people", () => {
    expect(setIconLabel("arrow-left-up")).toBe("Arrow left up");
  });

  it("load one shard for one icon, and nothing for a name the set lacks", async () => {
    expect(setIconBody("mingcute", "pizza")).toBeUndefined();
    const body = await loadSetIcon("mingcute", "pizza");
    expect(body).toStartWith("<path d=");
    expect(setIconBody("mingcute", "pizza")).toBe(body);
    expect(await loadSetIcon("mingcute", "no-such-icon")).toBeNull();
  });

  it("put every icon of the list in the shard its place says", async () => {
    const index = await loadIconSet("mingcute");
    expect(index.byName.size).toBeGreaterThan(2000);
    expect(SHARDS.length).toBe(Math.ceil(index.byName.size / SHARD_SIZE));
    const sample = [...index.byName.values()].filter((_, i) => i % 97 === 0);
    for (const info of sample) {
      const shard = await SHARDS[info.shard]!();
      expect(Object.hasOwn(shard.default, info.name)).toBe(true);
    }
  });

  it("are found by the start of a word, the name before the category", async () => {
    const index = await loadIconSet("mingcute");
    const found = searchSetIcons(index, "piz");
    expect(found[0]?.name).toBe("pizza");
    const food = searchSetIcons(index, "food");
    expect(food.length).toBeGreaterThan(20);
    expect(food.every((icon) => icon.category === "Food")).toBe(true);
    expect(searchSetIcons(index, "")).toEqual([]);
  });
});
