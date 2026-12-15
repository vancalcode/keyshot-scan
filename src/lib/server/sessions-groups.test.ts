import { describe, expect, it } from "vitest";
import { groupIsOpenAt, openGroups, tickGroupIds } from "../sessions";
import type { Instrument } from "../types";
import { buildAShareInstrument } from "../watchlist-edit";
import { WATCHLIST } from "../watchlist";

const at = (iso: string) => new Date(iso);

function aShare(): Instrument {
  const built = buildAShareInstrument({ name: "贵州茅台", code: "600519" });
  if ("error" in built) throw new Error(built.error);
  return built;
}

describe("background tick grouping", () => {
  const mondayMorning = at("2026-12-07T10:00:00+08:00");
  const mondayLunch = at("2026-12-07T12:00:00+08:00");
  const saturday = at("2026-12-05T10:00:00+08:00");
  const mondayUsPreOpen = at("2026-12-07T22:00:00+08:00");
  const mondayUsOpen = at("2026-12-07T23:00:00+08:00");

  it("scans futures and OKX on a Monday morning but leaves US perps alone", () => {
    expect(tickGroupIds("futures", mondayMorning)).toContain("fut.SS");
    expect(tickGroupIds("us", mondayMorning)).toEqual([]);
    expect(tickGroupIds("crypto", mondayMorning).sort()).toEqual(["okx.BTC", "okx.ETH"]);
    expect(tickGroupIds("metals", mondayMorning).sort()).toEqual(["okx.XAG", "okx.XAU"]);
  });

  it("gates US perps on 09:30 New York", () => {
    expect(tickGroupIds("us", mondayUsPreOpen)).toEqual([]);
    expect(tickGroupIds("us", mondayUsOpen)).toHaveLength(5);
  });

  it("keeps A-shares off during lunch and on weekends", () => {
    const list = [...WATCHLIST, aShare()];
    expect(tickGroupIds("a_share", mondayMorning, list)).toEqual(["ash.600519"]);
    expect(tickGroupIds("a_share", mondayLunch, list)).toEqual([]);
    expect(tickGroupIds("a_share", saturday, list)).toEqual([]);
  });

  it("orders open groups cheapest first and reports only 24×7 groups on weekends", () => {
    expect(openGroups(mondayMorning).slice(0, 2)).toEqual(["crypto", "metals"]);
    expect(openGroups(mondayMorning)).toContain("fx");
    expect(openGroups(saturday)).toEqual(["crypto", "metals"]);
    expect(groupIsOpenAt("futures", saturday)).toBe(false);
    expect(groupIsOpenAt("fx", saturday)).toBe(false);
    expect(groupIsOpenAt("fx", mondayMorning)).toBe(true);
    expect(tickGroupIds("fx", saturday)).toEqual([]);
    expect(tickGroupIds("fx", mondayMorning)).toContain("yf.EURUSD");
    expect(groupIsOpenAt("crypto", saturday)).toBe(true);
  });
});
