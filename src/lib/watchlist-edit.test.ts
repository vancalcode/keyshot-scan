import { describe, expect, it } from "vitest";
import { marketGroupOf } from "./markets";
import {
  addToPatch,
  buildFuturesInstrument,
  buildOkxInstrument,
  emptyWatchlistPatch,
  mergeWatchlist,
  removeFromPatch,
  resolveScanUniverse,
} from "./watchlist-edit";
import { WATCHLIST } from "./watchlist";

describe("watchlist merge", () => {
  it("removes a default, adds it back, and restores the original list", () => {
    const removed = removeFromPatch(emptyWatchlistPatch(), "fut.SS");
    expect(mergeWatchlist(removed).some((item) => item.id === "fut.SS")).toBe(false);
    expect(mergeWatchlist(removed)).toHaveLength(WATCHLIST.length - 1);

    const restoredOne = addToPatch(removed, WATCHLIST.find((item) => item.id === "fut.SS")!);
    expect(mergeWatchlist(restoredOne).map((item) => item.id)).toEqual(WATCHLIST.map((item) => item.id));

    const added = addToPatch(emptyWatchlistPatch(), {
      id: "fut.RB",
      name: "螺纹钢",
      venue: "SHFE",
      kind: "futures",
      root: "RB",
      priority: "core",
      snapshotContract: "RB0",
      contractQuality: "degraded",
      marketGroup: "futures",
    });
    expect(mergeWatchlist(added).some((item) => item.id === "fut.RB")).toBe(true);
    expect(mergeWatchlist(removeFromPatch(added, "fut.RB")).some((item) => item.id === "fut.RB")).toBe(false);
    expect(mergeWatchlist(emptyWatchlistPatch())).toHaveLength(WATCHLIST.length);
  });
});

describe("scan universe", () => {
  it("accepts a custom futures or OKX name and rejects A-shares and index proxies", () => {
    const rb = buildFuturesInstrument({ name: "螺纹钢", venue: "SHFE", root: "rb" });
    expect("error" in rb).toBe(false);
    const share = buildFuturesInstrument({ name: "茅台", venue: "SHFE", root: "600519" });
    expect(share).toEqual({ error: "这像 A 股代码。这里不编股票代码。" });
    const proxy = buildOkxInstrument("NQ-USDT-SWAP", "crypto", "纳指");
    expect("error" in proxy).toBe(true);

    const sol = buildOkxInstrument("SOL-USDT-SWAP", "crypto", "SOL");
    expect("error" in sol).toBe(false);
    if ("error" in sol) return;
    expect(sol.marketGroup).toBe("crypto");

    const forced = buildOkxInstrument("XAU-USDT-SWAP", "crypto");
    expect("error" in forced).toBe(false);
    if (!("error" in forced)) expect(marketGroupOf(forced)).toBe("metals");

    const ambiguous = buildOkxInstrument("SOL-USDT-SWAP", null);
    expect(ambiguous).toEqual({ error: "选一个分组：美股、加密货币或贵金属。" });

    const resolved = resolveScanUniverse([rb, { kind: "futures", root: "600519", venue: "SHFE", name: "茅台" }, sol], ["fut.RB", "okx.SOL"]);
    expect(resolved.instruments.map((item) => item.id)).toEqual(["fut.RB", "okx.SOL"]);
    expect(resolved.ids).toEqual(["fut.RB", "okx.SOL"]);
    expect(resolved.rejected).toBe(1);

    const defaults = resolveScanUniverse(undefined, ["fut.SS", "nope"]);
    expect(defaults.instruments).toHaveLength(WATCHLIST.length);
    expect(defaults.ids).toEqual(["fut.SS"]);
  });
});
