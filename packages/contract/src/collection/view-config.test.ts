import { describe, expect, it } from "bun:test";

import { ViewConfig } from "../database/index.ts";
import { activeSorts, queriedGroups } from "./view-config.ts";

const due = { propertyId: "due", direction: "asc" as const };
const points = { propertyId: "points", direction: "desc" as const };

describe("a view's stored settings", () => {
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
