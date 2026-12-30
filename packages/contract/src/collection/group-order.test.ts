import { describe, expect, it } from "bun:test";

import { groupEntries, moveGroup, showGroup, withBucket, withOrder } from "./group-order.ts";

const status = { propertyId: "status", direction: "asc" as const };

describe("group order", () => {
  it("offers hidden groups after the shown ones, and 'no value' even when no page lacks one", () => {
    const manual = { ...status, order: ["Done", "Todo"] };
    expect(groupEntries(manual, ["Todo", "Doing", "Done"])).toEqual([
      { key: "Done", shown: true },
      { key: "Todo", shown: true },
      { key: "Doing", shown: false },
      { key: null, shown: false },
    ]);
  });

  it("moves a column beside another, and to the end when the target is hidden", () => {
    const order = ["Todo", "Doing", "Done"];
    expect(moveGroup(order, "Done", "Todo", "before")).toEqual(["Done", "Todo", "Doing"]);
    expect(moveGroup(order, "Todo", "Doing", "after")).toEqual(["Doing", "Todo", "Done"]);
    expect(moveGroup(order, "Todo", "Blocked", "before")).toEqual(["Doing", "Done", "Todo"]);
  });

  it("hides a group and shows it again at the end", () => {
    expect(showGroup(["Todo", null, "Done"], null, false)).toEqual(["Todo", "Done"]);
    expect(showGroup(["Todo", "Done"], null, true)).toEqual(["Todo", "Done", null]);
  });

  it("shows every group of another date bucket, since the old order and folds name none of them", () => {
    const months = {
      propertyId: "due",
      direction: "desc" as const,
      dateBucket: "month" as const,
      order: ["2026-11", "2026-12"],
      collapsed: ["2026-11", null],
      hideEmpty: true,
    };
    expect(withBucket(months, "week")).toEqual({
      propertyId: "due",
      direction: "desc",
      dateBucket: "week",
      collapsed: [null],
      hideEmpty: true,
    });
    expect(withBucket(months, "month")).toEqual(months);
  });

  it("drops the key when going back to the automatic order", () => {
    expect(withOrder({ ...status, order: ["Todo"], hideEmpty: true }, null)).toEqual({
      ...status,
      hideEmpty: true,
    });
  });
});
