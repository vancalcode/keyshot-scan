import { describe, expect, it } from "vitest";
import { orderForScan } from "./present";
import type { ColumnStatus } from "../types";
import { WATCHLIST } from "../watchlist";

const ids = ["fut.SS", "fut.JD", "fut.JM"];
const items = ids.map((id) => {
  const found = WATCHLIST.find((item) => item.id === id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
});

describe("scan order (design doc 9.4)", () => {
  it("re-checks hard signals first, then candidates, then the rest", () => {
    const columns: Record<string, ColumnStatus> = {
      "fut.SS": "WATCH",
      "fut.JD": "HARD_SIGNAL",
      "fut.JM": "CANDIDATE",
    };
    const ordered = orderForScan(items, (id) => columns[id] ?? "NO_DATA");
    expect(ordered.map((item) => item.id)).toEqual(["fut.JD", "fut.JM", "fut.SS"]);
  });
});
