import { describe, expect, it } from "bun:test";

import { ViewConfig } from "../database/index.ts";
import { activeSorts, queriedGroups, retypeInFilter } from "./view-config.ts";

const due = { propertyId: "due", direction: "asc" as const };
const points = { propertyId: "points", direction: "desc" as const };

describe("a view's stored settings", () => {
  it("say the same of options after the property became a list of them, or one", () => {
    const condition = { type: "condition" as const, propertyId: "tags" };
    const is = { ...condition, op: "eq" as const, value: "Todo" };
    const contains = { ...condition, op: "contains" as const, value: "Todo" };
    const [select, multi, text] = ["select", "multiSelect", "text"] as const;
    expect(retypeInFilter(is, { id: "tags", from: select, to: multi })).toEqual(contains);
    expect(retypeInFilter(contains, { id: "tags", from: multi, to: select })).toEqual(is);
    // Part of a text is no option.
    expect(retypeInFilter(contains, { id: "tags", from: text, to: select })).toBeNull();
  });

  it("sort by the properties there are, not by a deleted one", () => {
    const config = { sorts: [due, points] };
    expect(activeSorts(config, [{ id: "points" }])).toEqual([points]);
    expect(activeSorts(config, [{ id: "due", deletedAt: "2027-01-05T09:00:00.000Z" }])).toEqual([]);
  });

  it("query sub-groups only for a board, in an app that draws them", () => {
    const groupBy = { propertyId: "status", direction: "asc" as const };
    const subGroupBy = { propertyId: "owner", direction: "asc" as const };
    const config = ViewConfig.parse({ groupBy, subGroupBy });
    expect(queriedGroups({ type: "board", config }, true)).toEqual({ groupBy, subGroupBy });
    expect(queriedGroups({ type: "table", config }, true)).toEqual({ groupBy, subGroupBy: null });
    expect(queriedGroups({ type: "board", config }, false)).toEqual({ groupBy, subGroupBy: null });
  });
});
